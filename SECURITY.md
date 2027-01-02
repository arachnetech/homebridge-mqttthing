# Security Policy

## Reporting a vulnerability

Please don't report security problems in a public issue. Report them privately instead: [Report a vulnerability](https://github.com/arachnetech/homebridge-mqttthing/security/advisories/new). Only the maintainers can see the report. You need a GitHub account.

Please include:

- the versions of this plugin, Homebridge and Node.js
- what someone could do by using the problem, and how to reproduce it
- the relevant part of your configuration, without passwords and other private details

## Supported versions

Security fixes are made in the latest version only.

## Code in the configuration

[Apply functions](docs/Configuration.md#apply-functions) and [codecs](docs/Codecs.md) are code which the plugin runs with the same rights as Homebridge. This is intended. Only use code which you trust, and only give people who you trust access to the Homebridge configuration.
