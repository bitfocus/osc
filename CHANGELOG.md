# Changelog

## [0.2.0](https://github.com/bitfocus/osc/compare/v0.1.1...v0.2.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* malformed received packets emit decodeError, not error. Invalid argument values, and unterminated strings when reading, now throw.

### Features

* type the address and port arguments of send for each transport ([0cdb5df](https://github.com/bitfocus/osc/commit/0cdb5df255dbdab90c453d4b59b5c7d9c2a4dd82))


### Bug Fixes

* harden ports and codec against bad data and misuse ([f0118f2](https://github.com/bitfocus/osc/commit/f0118f2a139538326626e175921e6d512c6af535))

## [0.1.1](https://github.com/bitfocus/osc/compare/v0.1.0...v0.1.1) (2026-12-23)


### Bug Fixes

* don't add the socket's listeners again when reopening a TCP port ([a653696](https://github.com/bitfocus/osc/commit/a653696a4caa4b947f4c366a42f4147807a9c009))
* let a UDP port be opened again after failing to bind ([b6aa225](https://github.com/bitfocus/osc/commit/b6aa225892bddac827e2f59e16321cf5417d8af5))
* use the serialport-loader, which checks if the optional dependency exists before using it ([654b98f](https://github.com/bitfocus/osc/commit/654b98fe4129c4fff80607ac76810eaf5ed06175))
* write numeric strings as int64s, and convert other values to strings ([392b2c9](https://github.com/bitfocus/osc/commit/392b2c98e115a07dc72fcec8993da56ff6f0a6e8))
