# Claude Conversation Exporter

A lightweight Chrome extension to export Claude conversations as Markdown and automatically download user-uploaded images.

## Features

- Export the current Claude conversation to a `.md` file.
- Download images sent by the user in the conversation.
- Use Claude conversation data first, with a visible copy-button fallback.
- Run only on `https://claude.ai/*`.
- No external services or tracking.

## Install

1. Download or clone this repository.
2. Open Chrome and go to `chrome://extensions`.
3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select the project folder.

## Use

1. Open a Claude conversation on `https://claude.ai`.
2. Click the extension icon.
3. Wait for the status box in the top-right corner.
4. The Markdown file downloads automatically.
5. Any images you sent in the conversation are downloaded automatically into a `conversation_name_images` download folder.

## Notes

- The extension runs only on `https://claude.ai/*`.
- It uses Claude's visible copy buttons, so very long conversations may require the messages to be loaded in the page first.
- Chrome may ask you to allow multiple downloads the first time a conversation contains several images.
- If Claude changes its button labels or DOM attributes, `exporter.js` may need selector updates.

## Repository Topics

Suggested GitHub topics:

`claude`, `claude-ai`, `chrome-extension`, `markdown`, `chat-export`, `conversation-export`, `browser-extension`

## License

MIT
