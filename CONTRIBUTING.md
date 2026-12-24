# 贡献指南

感谢你愿意为 `aiverse-plugin-skill` 做出贡献。

## 开发环境

- Node.js **>= 22.18**（使用 Node 内置 TypeScript 支持运行脚本与测试）
- Git

## 本地检查

```bash
cd skills/aiverse-plugin-skill
node --test tests/*.test.ts

cd ../..
node skills/aiverse-plugin-skill/scripts/plugin_release.ts skills/aiverse-plugin-skill/tests/fixtures/hello --check
```

提交前请确保上述命令通过。

## 提交规范

- 保持改动聚焦，一个 PR 尽量只解决一个问题。
- 提交信息使用清晰的英文/中文 Conventional Commits 风格，例如：
  - `docs: 同步插件面板接口说明`
  - `feat: 增加发布前清单校验`
  - `fix: 修复包审计路径检查`
- 修改 `scripts/plugin_release.ts` 或校验规则时，请同步补充/更新 `skills/aiverse-plugin-skill/tests/` 下的测试。
- 修改规范文档时，请确认与 AiVerse 宿主源码及 `references/` 文档保持一致。
- 不要提交 `node_modules/`、`plugin-packages/`、日志或本地构建产物。

## 提交 PR

1. Fork 仓库并从 `main` 创建分支。
2. 完成修改并运行本地检查。
3. 提交 PR，说明改动内容、影响范围与验证方式。
4. 等待 CI 通过。

## 许可证

贡献的代码将按本仓库的 [GPL-3.0](LICENSE) 许可证发布。
