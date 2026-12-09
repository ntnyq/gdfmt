# @gdfmt/wasm

Validated GDScript formatting for browsers and Web Workers.

```sh
pnpm add @gdfmt/wasm@latest
```

```js
import { createFormatter } from '@gdfmt/wasm'

const formatter = await createFormatter()
const result = formatter.formatSync('var value=1\n')
if (result.output !== null) console.log(result.output)
```

## Documentation

- [WebAssembly API, asset loading and Web Workers](https://gdfmt.ntnyq.dev/reference/wasm)
- [Try the formatter in your browser](https://gdfmt.ntnyq.dev/playground)
- [简体中文](https://gdfmt.ntnyq.dev/zh/reference/wasm)
