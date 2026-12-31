# Nudge

This plugin sends a Mac notification when a chat needs you, even if Pi's window is closed.

It tells you when:

- an agent asks for permission, a decision or a sign-in
- a chat finishes with a question for you
- a chat stops with an error

It waits 5 seconds first, and removes the notification once you've answered. Click a notification to open the chat.

Notifications come from a small app that you build once. This needs Xcode. Clone this repository, then run:

```sh
sh plugins/nudge/notifier/build.sh
```

Without it, they come from Script Editor and clicking them doesn't open the chat.

Nudge works out whether a chat ended with a question from its last message, so it sometimes gets this wrong.
