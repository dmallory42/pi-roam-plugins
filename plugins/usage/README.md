# Usage

This plugin shows how much you have left of your Claude, Codex and Google Antigravity limits.

It adds three meters to the title bar, one for each service. Each meter shows the limit you're closest to reaching, and changes colour when you have 25% left and again at 10%. Click the meters to see all of your limits and when they reset.

The Google meter is only for Gemini. Antigravity has separate limits for Claude and GPT models, which you can see by clicking the meters.

You need the `claude`, `codex` or `agy` CLI for each service you want to track, signed in on the machine that runs Pi Roam. The plugin asks each CLI for your limits every few minutes, which doesn't use any of your quota. An update to one of the CLIs could stop its meter from working.
