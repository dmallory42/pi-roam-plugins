# Antigravity

This plugin is a model provider for Google Antigravity. It lets you use the models from your Antigravity plan in Pi.

Every request goes through `agy`, Google's own CLI, running on your Mac. The plugin never reads your Google login or contacts Google itself. Usage counts towards your plan, as it does when you use `agy` in a terminal.

To use it, install `agy` and sign in.

Each edit and command shows as a step in the chat. Antigravity uses its own tools for files and commands, and can also use Pi's, such as documents, subagents and MCP servers.

**By default, Antigravity edits files and runs commands without asking you, and there is no sandbox.** It can delete files outside your project or push code. To approve each step yourself, choose **Asks first** under the message box, or make it the default in the settings.

A few things work differently from other models:

- When a chat goes over 400,000 tokens, Antigravity shortens its own memory before your next message.
- Pi's tool settings don't apply to Antigravity's own file and command tools.
- Chats have to run on the Mac that has `agy`.

An update to `agy` could stop the plugin from working. It was last tested with 1.6.7.
