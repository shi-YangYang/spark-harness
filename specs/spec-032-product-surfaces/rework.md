# 返工 · 独立构建输入
首次独立验收发现：完整源码构建包含新的共享提示模块，但中转 Docker 上下文、COPY 和两项独立构建测试仍按原清单取文件。这会使独立构建缺失输入。
仅在 .dockerignore、Dockerfile、tests/package-relay.test.ts、tests/package-workbench.test.ts 加入 web/src/service-message.ts。继续默认排除无关文件，不扩大运行时文件范围，不改界面逻辑。验证实际 Docker 构建及对应两个隔离场景后重新独立验收。
