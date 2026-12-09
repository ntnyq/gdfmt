# gdfmt for VS Code

Format GDScript in desktop VS Code and VS Code Web. The extension formats the
current buffer, including unsaved changes.

Install [gdfmt from Marketplace](https://marketplace.visualstudio.com/items?itemName=ntnyq.gdfmt).
On desktop, you can also run `code --install-extension ntnyq.gdfmt`.

Set gdfmt as the default formatter for GDScript. The example also enables
formatting on save.

```json
{
  "[gdscript]": {
    "editor.defaultFormatter": "ntnyq.gdfmt",
    "editor.formatOnSave": true
  }
}
```

## Documentation

- [VS Code installation and settings](https://gdfmt.ntnyq.dev/guide/integrations#vs-code)
- [VS Code Web setup and configuration limits](https://gdfmt.ntnyq.dev/guide/integrations#vs-code-web)
- [简体中文](https://gdfmt.ntnyq.dev/zh/guide/integrations#vs-code)
