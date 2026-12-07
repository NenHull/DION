# DION for VS Code

Syntax highlighting for `.dion` files, with the current grammar: `@Struct`, `@Table`, `@Blob`, `@Stream`, `@Model`, `@Route`, `@Nonce`, `@Schema`, `@Sign`, `@Encrypt`, the HTTP shortcuts (`@GET /path`, `@POST /path`…), the symbols `$ # ? * % &`, fields without a symbol, `~`, `+obj:`, nested table headers (`+obj(...)`, `+list[](...)`), `- ` list items, typed lists, `--`, inline arrays, maps, escapes (`\|` does not split a cell) and `//` comments. Directives outside the list show up as errors, as in the parser.

It replaces the legacy extension (AXON, `.axon`), which was not migrated.

## Install without publishing

Copy this folder to the VS Code extensions folder and restart the editor:

```powershell
Copy-Item -Recurse editors/vscode "$env:USERPROFILE/.vscode/extensions/dion-notation-0.1.0"
```

To build a `.vsix`: `npx @vscode/vsce package` inside this folder (it asks for `repository` and `publisher` in `package.json`).

## Tests

`npm run test` (at the root) includes `tests/vscode-grammar.test.js`, which checks the manifest and compiles each regex of the grammar.
