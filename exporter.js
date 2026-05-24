(() => {
  if (window.__claudeChatExporterRunning) {
    console.warn("Claude Chat Exporter is already running.");
    return;
  }

  window.__claudeChatExporterRunning = true;

  function setupClaudeExporter() {
    const originalWriteText = navigator.clipboard.writeText;
    const capturedResponses = [];
    const humanMessages = [];
    const downloadedImageKeys = new Set();
    let conversationData = null;
    let currentCapture = capturedResponses;
    let interceptorActive = true;

    const SELECTORS = {
      copyButton: 'button[data-testid="action-bar-copy"]',
      conversationTitle:
        '[data-testid="chat-title-button"] .truncate, button[data-testid="chat-title-button"] div.truncate',
      messageActionsGroup: '[role="group"][aria-label="Message actions"]',
      feedbackButton: 'button[aria-label="Give positive feedback"]'
    };

    const DELAYS = {
      copy: 100
    };

    function downloadMarkdown(content, filename) {
      const blob = new Blob([content], { type: "text/markdown" });
      downloadBlob(blob, filename);
    }

    function downloadBlob(blob, filename) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(a.href);
    }

    function delay(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function formatTimestamp(isoString) {
      if (!isoString) return null;

      return new Date(isoString).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit"
      });
    }

    function getClaudeOrgId() {
      const cookieOrgId = document.cookie.match(/lastActiveOrg=([^;]+)/)?.[1];
      if (cookieOrgId) return decodeURIComponent(cookieOrgId);

      const storageKeys = ["lastActiveOrg", "last_active_org", "organization_id", "organizationId"];
      for (const storage of [window.localStorage, window.sessionStorage]) {
        for (const key of storageKeys) {
          const value = storage.getItem(key);
          if (value) return value.replace(/^"|"$/g, "");
        }
      }

      for (const storage of [window.localStorage, window.sessionStorage]) {
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          const value = storage.getItem(key) ?? "";
          const match = value.match(/"lastActiveOrg"\s*:\s*"([^"]+)"/) ?? value.match(/"organization_id"\s*:\s*"([^"]+)"/);
          if (match?.[1]) return match[1];
        }
      }

      return null;
    }

    async function fetchConversationData() {
      try {
        const conversationId = window.location.pathname.split("/").pop();
        const orgId = getClaudeOrgId();

        if (!conversationId || !orgId) {
          console.warn("Could not get conversation/org ID");
          return null;
        }

        const url = `/api/organizations/${orgId}/chat_conversations/${conversationId}?tree=true&rendering_mode=messages&render_all_tools=true`;

        const response = await fetch(url, {
          credentials: "include",
          headers: { "Content-Type": "application/json" }
        });

        if (!response.ok) {
          console.warn(`Claude API error: ${response.status}`);
          return null;
        }

        return await response.json();
      } catch (error) {
        console.warn("Failed to fetch conversation data:", error);
        return null;
      }
    }

    function getMessageTimestamps(data) {
      const map = new Map();
      if (!data?.chat_messages) return map;

      for (const msg of data.chat_messages) {
        if (msg.sender === "human") {
          const text = msg.content?.map((content) => content.text ?? "").join("").trim();
          if (text) map.set(text, formatTimestamp(msg.created_at));
        }
      }

      return map;
    }

    function getSenderLabel(sender) {
      if (sender === "human") return "Human";
      if (sender === "assistant") return "Claude";
      if (sender === "claude") return "Claude";
      return sender ? sender.charAt(0).toUpperCase() + sender.slice(1) : "Message";
    }

    function extractTextFromValue(value, seen = new WeakSet()) {
      if (!value) return "";
      if (typeof value === "string") return value;
      if (typeof value !== "object") return "";
      if (seen.has(value)) return "";
      seen.add(value);

      if (Array.isArray(value)) {
        return value
          .map((item) => extractTextFromValue(item, seen))
          .filter(Boolean)
          .join("\n\n")
          .trim();
      }

      if (typeof value.text === "string") return value.text;
      if (typeof value.content === "string") return value.content;

      if (Array.isArray(value.content)) {
        return extractTextFromValue(value.content, seen);
      }

      if (Array.isArray(value.children)) {
        return extractTextFromValue(value.children, seen);
      }

      return "";
    }

    function getApiMarkdownMessages(data) {
      if (!data?.chat_messages) return [];

      return data.chat_messages
        .filter((message) => message.sender === "human" || message.sender === "assistant" || message.sender === "claude")
        .map((message, index) => {
          const text =
            extractTextFromValue(message.content) ||
            extractTextFromValue(message.text) ||
            extractTextFromValue(message.message) ||
            "";
          const imageCount = message.sender === "human" ? getApiImageDownloads({ chat_messages: [message] }).length : 0;

          return {
            index,
            sender: message.sender,
            label: getSenderLabel(message.sender),
            timestamp: formatTimestamp(message.created_at),
            content: text.trim(),
            imageCount
          };
        })
        .filter((message) => message.content || message.imageCount > 0);
    }

    function sanitizeFilename(value) {
      return value
        .replace(/[<>:"/\\|?*]/g, "_")
        .replace(/\s+/g, "_")
        .replace(/_{2,}/g, "_")
        .replace(/^_+|_+$/g, "")
        .toLowerCase()
        .substring(0, 100);
    }

    function getExtensionFromMime(mimeType) {
      const normalized = mimeType?.split(";")[0]?.trim().toLowerCase();
      const extensions = {
        "image/jpeg": "jpg",
        "image/jpg": "jpg",
        "image/png": "png",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/avif": "avif",
        "image/heic": "heic",
        "image/heif": "heif",
        "image/svg+xml": "svg"
      };

      return extensions[normalized] ?? null;
    }

    function getExtensionFromUrl(url) {
      try {
        const pathname = new URL(url, window.location.href).pathname;
        const extension = pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
        return extension && ["jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "svg"].includes(extension)
          ? extension.replace("jpeg", "jpg")
          : null;
      } catch {
        return null;
      }
    }

    function sanitizeImageFilename(value, fallback, extension) {
      const base = sanitizeFilename(String(value || fallback || "image")) || fallback || "image";
      const cleanedExtension = extension ? extension.replace(/^\./, "") : "jpg";
      return base.endsWith(`.${cleanedExtension}`) ? base : `${base}.${cleanedExtension}`;
    }

    function isImageMime(value) {
      return typeof value === "string" && value.toLowerCase().startsWith("image/");
    }

    function isLikelyImageUrl(value) {
      if (typeof value !== "string") return false;
      if (value.startsWith("data:image/")) return true;
      return /\.(jpe?g|png|gif|webp|avif|heic|heif|svg)(\?|#|$)/i.test(value);
    }

    function getObjectMime(value) {
      if (!value || typeof value !== "object") return null;
      return value.mime_type ?? value.mimeType ?? value.content_type ?? value.contentType ?? value.media_type ?? value.mediaType ?? value.file_type ?? null;
    }

    function getObjectName(value) {
      if (!value || typeof value !== "object") return null;
      return value.file_name ?? value.filename ?? value.name ?? value.title ?? value.display_name ?? null;
    }

    function collectImageCandidates(value, candidates, context = {}, seen = new WeakSet()) {
      if (!value || typeof value !== "object") return;
      if (seen.has(value)) return;
      seen.add(value);

      const mime = getObjectMime(value) ?? context.mime;
      const name = getObjectName(value) ?? context.name;
      const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
      const looksLikeImage = isImageMime(mime) || type === "image" || type === "image_asset";

      const urlKeys = [
        "url",
        "file_url",
        "fileUrl",
        "download_url",
        "downloadUrl",
        "image_url",
        "imageUrl",
        "preview_url",
        "previewUrl",
        "thumbnail_url",
        "thumbnailUrl",
        "signed_url",
        "signedUrl",
        "asset_url",
        "assetUrl"
      ];

      for (const key of urlKeys) {
        const url = value[key];
        if (typeof url === "string" && (looksLikeImage || isLikelyImageUrl(url))) {
          candidates.push({ kind: "url", url, mime, name });
        }
      }

      if (typeof value.source === "string" && (looksLikeImage || isLikelyImageUrl(value.source))) {
        candidates.push({ kind: "url", url: value.source, mime, name });
      }

      if (value.source && typeof value.source === "object") {
        const sourceMime = getObjectMime(value.source) ?? mime;
        if (isImageMime(sourceMime) && typeof value.source.data === "string") {
          candidates.push({ kind: "base64", data: value.source.data, mime: sourceMime, name });
        }
      }

      if (isImageMime(mime) && typeof value.data === "string") {
        candidates.push({ kind: "base64", data: value.data, mime, name });
      }

      const nextContext = { mime, name };
      for (const child of Object.values(value)) {
        if (Array.isArray(child)) {
          child.forEach((item) => collectImageCandidates(item, candidates, nextContext, seen));
        } else if (child && typeof child === "object") {
          collectImageCandidates(child, candidates, nextContext, seen);
        }
      }
    }

    function getApiImageDownloads(data) {
      const images = [];
      if (!data?.chat_messages) return images;

      data.chat_messages.forEach((message, messageIndex) => {
        if (message.sender !== "human") return;

        const candidates = [];
        collectImageCandidates(message, candidates);

        candidates.forEach((candidate) => {
          const extension =
            getExtensionFromMime(candidate.mime) ??
            (candidate.kind === "url" ? getExtensionFromUrl(candidate.url) : null) ??
            "jpg";
          const fallback = `human_message_${String(messageIndex + 1).padStart(2, "0")}_image_${String(images.length + 1).padStart(2, "0")}`;

          images.push({
            ...candidate,
            filename: sanitizeImageFilename(candidate.name, fallback, extension)
          });
        });
      });

      return images;
    }

    function getDomImageDownloads() {
      const images = [];
      const humanActionGroups = [...document.querySelectorAll(SELECTORS.messageActionsGroup)].filter(
        (group) => !group.querySelector(SELECTORS.feedbackButton)
      );

      humanActionGroups.forEach((group, groupIndex) => {
        const container =
          group.closest("[data-testid]")?.parentElement ??
          group.closest("article") ??
          group.closest("div");
        const imageElements = [...(container?.querySelectorAll("img") ?? [])];

        imageElements.forEach((image, imageIndex) => {
          const src = image.currentSrc || image.src;
          const isLargeEnough = image.naturalWidth >= 80 && image.naturalHeight >= 80;
          if (!src || !isLargeEnough) return;

          const extension = getExtensionFromUrl(src) ?? "jpg";
          images.push({
            kind: "url",
            url: src,
            filename: sanitizeImageFilename(
              image.alt,
              `human_message_${String(groupIndex + 1).padStart(2, "0")}_image_${String(imageIndex + 1).padStart(2, "0")}`,
              extension
            )
          });
        });
      });

      return images;
    }

    function dedupeImageDownloads(images) {
      const unique = [];
      const seen = new Set();

      images.forEach((image) => {
        const key = image.kind === "base64" ? `${image.mime}:${image.data.slice(0, 80)}` : image.url;
        if (seen.has(key)) return;
        seen.add(key);
        unique.push(image);
      });

      return unique;
    }

    function dataUrlToBlob(dataUrl) {
      const [metadata, data] = dataUrl.split(",");
      const mime = metadata.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);

      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }

      return new Blob([bytes], { type: mime });
    }

    function base64ToBlob(data, mime = "application/octet-stream") {
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);

      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }

      return new Blob([bytes], { type: mime });
    }

    async function downloadImage(image, index, title) {
      const extension = image.filename.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? "jpg";
      const filename = `${title}_images/${String(index + 1).padStart(2, "0")}_${sanitizeImageFilename(
        image.filename,
        "image",
        extension
      )}`;
      const key = image.kind === "base64" ? `${image.mime}:${image.data.slice(0, 80)}` : image.url;

      if (downloadedImageKeys.has(key)) return true;
      downloadedImageKeys.add(key);

      try {
        if (image.kind === "base64") {
          downloadBlob(base64ToBlob(image.data, image.mime), filename);
          return true;
        }

        if (image.url.startsWith("data:image/")) {
          downloadBlob(dataUrlToBlob(image.url), filename);
          return true;
        }

        const response = await fetch(new URL(image.url, window.location.href).toString(), {
          credentials: "include"
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const blob = await response.blob();
        downloadBlob(blob, filename);
        return true;
      } catch (error) {
        console.warn(`Failed to download image ${filename}:`, error);
        return false;
      }
    }

    async function downloadUserImages(title) {
      const images = dedupeImageDownloads([...getApiImageDownloads(conversationData), ...getDomImageDownloads()]);
      let downloadedCount = 0;

      for (let i = 0; i < images.length; i += 1) {
        statusDiv.textContent = `Downloading images ${i + 1}/${images.length}...`;
        if (await downloadImage(images[i], i, title)) {
          downloadedCount += 1;
        }
        await delay(150);
      }

      return { found: images.length, downloaded: downloadedCount };
    }

    function getConversationTitle() {
      if (conversationData?.name) {
        const title = conversationData.name.trim();
        if (title && title !== "New conversation") {
          return sanitizeFilename(title);
        }
      }

      const titleElement = document.querySelector(SELECTORS.conversationTitle);
      const title = titleElement?.textContent?.trim();

      if (!title || title === "Claude" || title.includes("New conversation")) {
        return "claude_conversation";
      }

      return sanitizeFilename(title);
    }

    navigator.clipboard.writeText = function (text) {
      if (interceptorActive && text) {
        const type = currentCapture === humanMessages ? "user" : "claude";
        console.log(`Captured ${type} message ${currentCapture.length + 1}`);
        currentCapture.push({ type, content: text });
        updateStatus();
      }

      return originalWriteText.apply(this, arguments);
    };

    const statusDiv = document.createElement("div");
    statusDiv.style.cssText = `
      position: fixed; top: 10px; right: 10px; z-index: 2147483647;
      background: #1f6feb; color: white; padding: 10px 15px;
      border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 12px; box-shadow: 0 2px 10px rgba(0,0,0,0.3);
      max-width: 320px;
    `;
    document.body.appendChild(statusDiv);

    function updateStatus() {
      statusDiv.textContent = `Human: ${humanMessages.length} | Claude: ${capturedResponses.length}`;
    }

    function getCopyButtons(claudeOnly) {
      const actionGroups = document.querySelectorAll(SELECTORS.messageActionsGroup);
      const buttons = [];

      actionGroups.forEach((group) => {
        const hasFeedback = Boolean(group.querySelector(SELECTORS.feedbackButton));
        if (hasFeedback === claudeOnly) {
          const copyButton = group.querySelector(SELECTORS.copyButton);
          if (copyButton) buttons.push(copyButton);
        }
      });

      return buttons;
    }

    async function triggerCopyButtons(buttons) {
      for (let i = 0; i < buttons.length; i += 1) {
        try {
          if (buttons[i].offsetParent !== null) {
            buttons[i].scrollIntoView({ behavior: "instant", block: "nearest" });
            buttons[i].click();
            console.log(`Clicked copy button ${i + 1}/${buttons.length}`);
          }
        } catch (error) {
          console.warn(`Failed to click button ${i + 1}:`, error);
        }

        if (i < buttons.length - 1) {
          await delay(DELAYS.copy);
        }
      }
    }

    function buildMarkdownFromApi(messages) {
      let markdown = "# Conversation with Claude\n\n";

      messages.forEach((message) => {
        const header = message.timestamp ? `## ${message.label} (${message.timestamp}):` : `## ${message.label}:`;
        markdown += `${header}\n\n`;

        if (message.content) {
          markdown += `${message.content}\n\n`;
        }

        if (message.imageCount > 0) {
          const plural = message.imageCount === 1 ? "image attachment exported separately" : "image attachments exported separately";
          markdown += `_[${message.imageCount} ${plural}]_\n\n`;
        }

        markdown += "---\n\n";
      });

      return markdown;
    }

    function buildMarkdown(timestamps, apiMessages = []) {
      if (apiMessages.length > 0) {
        return buildMarkdownFromApi(apiMessages);
      }

      let markdown = "# Conversation with Claude\n\n";
      const maxLength = Math.max(humanMessages.length, capturedResponses.length);

      for (let i = 0; i < maxLength; i += 1) {
        if (i < humanMessages.length && humanMessages[i].content) {
          const timestamp = timestamps?.get(humanMessages[i].content?.trim());
          const header = timestamp ? `## Human (${timestamp}):` : "## Human:";
          markdown += `${header}\n\n${humanMessages[i].content}\n\n---\n\n`;
        }

        if (i < capturedResponses.length) {
          markdown += `## Claude:\n\n${capturedResponses[i].content}\n\n---\n\n`;
        }
      }

      return markdown;
    }

    async function waitForClipboardOperations(targetArray, expectedCount) {
      const maxWaitTime = 2000;
      const checkInterval = 100;
      let elapsed = 0;

      while (elapsed < maxWaitTime) {
        if (targetArray.length >= expectedCount) {
          console.log(`All ${expectedCount} messages captured in ${elapsed}ms`);
          return;
        }

        await delay(checkInterval);
        elapsed += checkInterval;
      }

      console.warn(`Timeout: captured ${targetArray.length}/${expectedCount} messages`);
    }

    async function startExport() {
      try {
        statusDiv.textContent = "Fetching conversation data...";
        conversationData = await fetchConversationData();
        const timestamps = getMessageTimestamps(conversationData);
        const apiMessages = getApiMarkdownMessages(conversationData);

        if (conversationData) {
          console.log(`Got timestamps for ${timestamps.size} human messages`);
        }

        if (apiMessages.length > 0) {
          statusDiv.textContent = `Exporting ${apiMessages.length} API messages...`;
          await completeExport(timestamps, apiMessages);
          return;
        }

        const humanButtons = getCopyButtons(false);
        const claudeButtons = getCopyButtons(true);

        if (humanButtons.length === 0 && claudeButtons.length === 0) {
          throw new Error("No messages found. Open a Claude conversation first, then reload the page and try again.");
        }

        statusDiv.textContent = "Copying human messages...";
        currentCapture = humanMessages;
        await triggerCopyButtons(humanButtons);
        await waitForClipboardOperations(humanMessages, humanButtons.length);

        statusDiv.textContent = "Copying Claude responses...";
        currentCapture = capturedResponses;
        await triggerCopyButtons(claudeButtons);
        await waitForClipboardOperations(capturedResponses, claudeButtons.length);

        await completeExport(timestamps);
      } catch (error) {
        statusDiv.textContent = `Error: ${error.message}`;
        statusDiv.style.background = "#d1242f";
        console.error("Export failed:", error);
      } finally {
        setTimeout(cleanup, 3000);
      }
    }

    async function completeExport(timestamps, apiMessages = []) {
      interceptorActive = false;

      if (apiMessages.length === 0 && humanMessages.length === 0 && capturedResponses.length === 0) {
        statusDiv.textContent = "No messages captured.";
        statusDiv.style.background = "#d1242f";
        return;
      }

      const markdown = buildMarkdown(timestamps, apiMessages);
      const title = getConversationTitle();
      const filename = `${title}.md`;
      downloadMarkdown(markdown, filename);

      const imageResult = await downloadUserImages(title);

      statusDiv.textContent = `Downloaded: ${filename} + ${imageResult.downloaded}/${imageResult.found} images`;
      statusDiv.style.background = "#238636";

      console.log("Claude conversation export complete.");
    }

    function cleanup() {
      navigator.clipboard.writeText = originalWriteText;
      window.__claudeChatExporterRunning = false;

      if (document.body.contains(statusDiv)) {
        document.body.removeChild(statusDiv);
      }
    }

    updateStatus();
    setTimeout(startExport, 1000);
  }

  setupClaudeExporter();
})();
