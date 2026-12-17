# Spark SDK 的默认数据归属
## Context
工厂和命名构造器原来各自选择启动入口。无参数构造可能沿用系统 DSH_HOME，工厂对象也不属于 SparkHarness。
## Decision
工厂和直接构造复用 SparkHarness，它仍是原生类的子类。命名构造器默认数据放到 Spark 自己的 sdk/；工厂使用传入的 home。显式指定的启动目录或二进制继续有效。
## Reason
用户要求一个 Spark 内核、各自的个性化与数据，并且不改变已有 DSH。消息来自哪里不参与启动入口选择。
## Consequences
不移动旧数据。此前依赖父进程 DSH_HOME 的调用方可明确传入 dshHome；原名的上游构造器行为不变。
