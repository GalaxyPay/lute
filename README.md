![image](assets/lute-readme.png) <!-- markdownlint-disable MD041 -->

# Lute

[![CodeQL](https://github.com/GalaxyPay/lute/actions/workflows/codeql.yml/badge.svg)](https://github.com/GalaxyPay/lute/actions/workflows/codeql.yml) [![Snyk Security Monitored](https://img.shields.io/badge/Security-monitored-8A2BE2?logo=snyk)](https://snyk.io/test/github/GalaxyPay/lute) [![License](https://img.shields.io/badge/License-AGPL--3.0-3DA639?logo=opensourceinitiative&logoColor=white)](LICENSE)

An open-source wallet for the [Algorand](https://algorand.co) blockchain, available as a **progressive web app** and **browser extension**.

**[lute.app](https://lute.app)**

## Features

- Manage Algorand and AVM assets from any modern browser
- Hardware wallet support via Ledger (WebHID / WebUSB)
- Cold storage for post-quantum (Falcon-1024) and classic keys with [Lute Airgap](https://github.com/GalaxyPay/lute-airgap), on a USB stick or an offline phone: transactions are signed offline and carried over as files or animated QR codes
- Installable as a PWA or browser extension
- Client-side key management: your keys reside on your device
- Built with audited cryptographic libraries

## Development

Requires **Node.js >= 22.16.0** and **pnpm**.

```sh
pnpm i
```

| Command              | Description                                                          |
| -------------------- | -------------------------------------------------------------------- |
| `pnpm dev`           | Web app with HMR                                                     |
| `pnpm devx`          | Browser extension with HMR                                           |
| `pnpm build`         | Production web build to `/dist`                                      |
| `pnpm buildx`        | Production extension build to `/extension`                           |
| `pnpm lint`          | Lint and auto-fix                                                    |
| `pnpm format`        | Format with Prettier                                                 |
| `pnpm check`         | Lint, format, type-check and unit tests without writing (as CI does) |
| `pnpm test`          | Unit tests (keystore, migration, sync, signing requests)             |
| `pnpm test:coverage` | Unit tests with a coverage report in `/coverage`                     |
| `pnpm test:localnet` | ARC-55 multisig and fee tests on localnet (`algokit localnet start`) |

## Contributing

See [CONTRIBUTING](.github/CONTRIBUTING.md).

## Security

If you discover a vulnerability, **do not open a public issue**. See [SECURITY](.github/SECURITY.md).

## License

[AGPL-3.0](LICENSE.md)
