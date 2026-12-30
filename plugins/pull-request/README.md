# Pull request

This plugin shows the status of each chat's GitHub pull request, both under the message box and next to the chat in the sidebar. Click the status under the message box to see any failing checks or open the PR on GitHub.

You need the [GitHub CLI](https://cli.github.com) installed and signed in on the machine that runs Pi Roam. Chats that run on other machines aren't supported.

## Which PR a chat shows

When a chat finishes a turn, the plugin looks for an open PR on the current branch in the chat's folder. The chat keeps showing that PR after it's merged, until it finishes a turn on a branch with another open PR.

Chats that share a folder can end up showing the same PR. If you open a PR from a different folder, such as a git worktree, the plugin won't find it.
