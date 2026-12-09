# Generated bindings

Every `.ts` file here is generated from a Rust type by
[ts-rs](https://github.com/Aleph-Alpha/ts-rs). Don't edit them by hand.

They are the types the UI and the Rust backend exchange: command arguments,
what commands return, and event payloads. `src/types.ts` re-exports them, and
`src/lib/api.ts` uses them for the requests it builds, so a change on the Rust
side that the UI doesn't follow fails `tsc`.

To regenerate after changing a type in `src-tauri`:

```sh
npm run bindings
```

That runs the ts-rs export tests. Settings (where the files go, and that
64-bit integers become `number`) are in `src-tauri/.cargo/config.toml`, which
is why the command runs from inside `src-tauri`.

To add a type: derive it on the Rust struct or enum, next to `Serialize` or
`Deserialize`:

```rust
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
```

A field Rust leaves out when empty (`skip_serializing_if`), or that the UI
may leave out (`#[serde(default)]`), is marked `#[cfg_attr(test, ts(optional))]`
so TypeScript calls it optional rather than nullable.
