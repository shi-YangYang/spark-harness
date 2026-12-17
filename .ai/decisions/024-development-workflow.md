# 开发直接读源码，生产保留编译入口

## Context
根目录原本已提供简短命令，但 dev 每次都运行完整生产构建；开发与交付路径混在一起。用户要求简化启动和打包并整理项目目录。

## Decision
沿用单个 npm 项目。开发入口直达 src/main.ts，生产以 npm run build 和 npm start 分开；两者复用运行资源、构建锁和原有内核预检，中转独立交付。在 scripts 内收纳工作台构建细节、在 web/src 内聚合功能和样式，不移动顶层目录和公共入口。

## Reason
锁定的 Node 能直接执行本项目的可擦除 TypeScript，开发无需反复生成生产 JS 与类型文件。按功能归档可让界面和样式相邻。

## Alternatives
不改用 monorepo，不增加仅转发 npm 的别名，不把整个 dist 作为可上传的中转包。

## Consequences
开发启动不能替代类型检查与生产编译；SDK 和生产启动仍需先构建。原产物布局及失败回退边界不变。
