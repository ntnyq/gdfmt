# @gdfmt/gdfmt

Validated GDScript formatting for Node.js and the command line.

```sh
pnpm add @gdfmt/gdfmt@latest
```

```js
import { format } from '@gdfmt/gdfmt'

const result = await format('var score=1\n')
if (result.output !== null) console.log(result.output)
```

Check formatting without installing a project dependency.

```sh
pnpm dlx @gdfmt/gdfmt@latest --check .
```

## Documentation

- [Node.js API and supported platforms](https://gdfmt.ntnyq.dev/reference/node)
- [CLI reference](https://gdfmt.ntnyq.dev/reference/cli)
- [简体中文](https://gdfmt.ntnyq.dev/zh/reference/node)
