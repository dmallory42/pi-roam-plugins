# Pi Roam plugins

Two plugins for [Pi Roam](https://pi.dev/roam):

- [Pull request](plugins/pull-request) shows the status of each chat's GitHub pull request.
- [Usage](plugins/usage) shows how much you have left of your Claude, Codex and Google Antigravity limits.

## Install

```sh
pi-roam plugin install git:github.com/dmallory42/pi-roam-plugins
```

This installs both plugins. You can turn either of them off on the Plugins page. They need Pi Roam 1.12 or later.

## Development

```sh
npm install --ignore-scripts
npm run check
npm test
```

To check both plugins in a browser, set `CHROMIUM_BIN` to the path of your Chrome executable and run `npm run shots`. This starts a temporary Pi and saves screenshots to `shots/`. It uses fake versions of `gh`, `claude`, `codex` and `agy`, so it doesn't use your accounts.

## Licence

MIT. Some of the code is based on [Edgardo Yoliani's Usage plugin](https://github.com/Yoliani/pi-roam-stack) and [Martin Gratzer's Pull request plugin](https://github.com/mgratzer/pi-roam-plugins), which are also MIT licensed.
