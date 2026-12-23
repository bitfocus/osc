# Changelog

## [0.3.0](https://github.com/bitfocus/osc/compare/v0.2.0...v0.3.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* OscUdpPort binds to 0.0.0.0 (or ::) and any free port by default, rather than 127.0.0.1:57121, and has no default remoteAddress or remotePort. OscTcpPort has no default port. Set these options to keep the old behaviour.
* untyped integer arguments are sent as int32 ('i') instead of float32 ('f'). Type them as { type: 'f', value } to keep sending floats.
* invalid blob, MIDI, colour, character and NaN integer values throw (or emit an error when sent) instead of being sent as something else. OscBinaryInput is ArrayBuffer | ArrayBufferView | readonly number[].

### Features

* add a reuseAddr option for UDP ([9ddbf96](https://github.com/bitfocus/osc/commit/9ddbf9609d3bd312291d2fb1cdbd03d133de2b37))
* add readOscPacketWithLength ([ad13ab4](https://github.com/bitfocus/osc/commit/ad13ab4029f3a8793d48855548c44c67a525de43))
* add sendAsync, reporting send failures to the caller ([bea9477](https://github.com/bitfocus/osc/commit/bea947774e2f5381cd972d0e314d5cc6a8b433ef))
* read packets that arrive back to back with framing 'none' ([42636ee](https://github.com/bitfocus/osc/commit/42636eebc077ea5af37303b4be1eadb0ed75565b))
* send untyped integer arguments as int32 ([ad6ad95](https://github.com/bitfocus/osc/commit/ad6ad957e4f0da3d75411ad16e2adc0796162129))


### Bug Fixes

* bind UDP ports to all addresses by default, and drop the 57121 defaults ([89c4cdf](https://github.com/bitfocus/osc/commit/89c4cdfa6da778f5feb9712871935af3239db90d))
* close OscTcpPort connections fully ([735977d](https://github.com/bitfocus/osc/commit/735977db53d41927451588f46a7a5d8f5ef76e66))
* pass on the errors of a socket given to OscUdpPort ([89ffabd](https://github.com/bitfocus/osc/commit/89ffabd35c8027fb6a74b7689e785ccdccfe6f9c))
* reject argument values that would be sent mangled ([01fac52](https://github.com/bitfocus/osc/commit/01fac52fb28b508b7d50de075a87a2567216b791))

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
