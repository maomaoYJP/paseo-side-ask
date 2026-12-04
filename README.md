# Side Ask (`side-ask`)

A clean, ephemeral text-selection Q&A plugin for [Paseo](https://paseo.sh).

Select text in a chat tab, Markdown preview tab, or code editor tab, click the floating **Ask** button, and ask follow-up questions in a dedicated tab inside the right **Explorer** sidebar. Conversations stay out of your main chat history and are deleted when closed.
## Screenshots

| Selection Trigger | Explorer Sidebar |
| --- | --- |
| ![Selection Trigger](assets/selection-trigger.png) | ![Explorer Sidebar](assets/sidebar-panel.png) |


## Features

- **Cross-tab selection trigger (Desktop & Web)**: Works in chat messages, Markdown previews, and file editors.
- **Ephemeral by design**: Runs with `background: true` and `labels["side-ask"] = "ephemeral"`, so it never clutters the workspace agent list. Closing the tab or plugin archives the session and removes its agent JSON record.
- **Model & thinking effort switcher**: Switch between any enabled model and thinking option directly in the composer, or use automatic mode to inherit the active chat or workspace model.
- **Responsive feedback**: Optimistic message rendering on send, animated processing indicator with live elapsed timer, copy action, and per-turn duration.

## Installation

### Install from Git

```bash
paseo plugin add git:maomaoYJP/paseo-side-ask
```

### Local development

```bash
npm install
npm run typecheck
paseo plugin install /path/to/paseo-side-ask
```

After making edits, reload the plugin:

```bash
paseo plugin reload side-ask
```

## Requirements

- Paseo `>=0.18.2`
- At least one enabled agent provider in Paseo

## License

[MIT](LICENSE)
