# Blink Comments

编辑器里按 **Alt+Q**。

光标在已配置的块注释里时，按标记做对应动作。不在时，跳到当前文件后面的下一个；当前文件没有，就到项目里的下一个，到末尾再从头找。

## 操作

两种操作各自配置要匹配的注释格式。`@blink delete` 不会被当成 `@blink`。

| 配置 | 默认 | 动作 |
| --- | --- | --- |
| `uncomment` | `["/* @blink */"]` | 解除注释：去掉开头、标记和结尾，留下正文 |
| `delete` | `["/* @blink delete */"]` | 删除整段注释 |

每种操作都是格式数组，可以写多种标注。

## 配置

```json
{
  "blinkComments.operations": {
    "uncomment": ["/* @blink */", "// @blink"],
    "delete": ["/* @blink delete */"]
  },
  "blinkComments.exclude": {
    "**/node_modules/**": true,
    "**/.git/**": true,
    "dist": true
  }
}
```

- `operations.uncomment` / `operations.delete`：各自的注释格式数组。每一项写成 `开头 标记 结尾`，标记可以有空格。同一操作里的多项都会匹配。
- `exclude`：跳到其他文件时跳过的文件和目录。`dist` 这种不带 `/` 和通配符的名字，匹配任意位置的同名文件或目录。当前文件不受排除影响。
