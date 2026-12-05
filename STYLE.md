# TypeScript 代码风格（Java 风味）

本规范只约束 **`src/core/`（领域层）**，让从 Java 转过来的工程师能像读 Java 一样读领域代码。
`src/adapters/` 下的 DSH 集成、React hooks、zod schema、OS 原生绑定保持 TS 惯例，不适用本规范。

原则：**显式 > 隐式，命名方法 > 匿名函数，清晰的控制流 > 短小的糖。**

## 一、类型与访问控制

1. 字段、参数、返回值**一律显式标注类型**，不依赖类型推断。
2. 类成员**显式写 `public` / `private` / `protected`**（TS 默认的 public 也要写出来）。
3. 领域概念用 `class` + `interface`：`interface` 表达契约，类实现契约。

```ts
// 好
export class SessionPurger {
  public async move(id: SessionId): Promise<boolean> {
    return true
  }
}

// 不好（省略类型、省略 public）
export class SessionPurger {
  async move(id) {
    return true
  }
}
```

## 二、控制流

4. **不用** `?.`、`??`、`as`、非空断言 `!`：

   | 写法 | 替代 |
   | --- | --- |
   | `obj?.field` | `if (obj !== null && obj !== undefined) { obj.field }` |
   | `x ?? fallback` | `if (x !== null && x !== undefined) { return x } return fallback`，或 `Optional`-式的命名辅助方法 |
   | `x as Type` | 类型守卫、显式收窄、或构造时校验 |
   | `x!.field` | 前置 null 检查后赋值 |

5. **显式 `if / else`**，少用三元；三元只允许出现在极简单的单值赋值。
6. 领域层**少用箭头函数**：优先命名方法 / `function`；只有作为回调传入时用箭头。

## 三、命名

7. 类 PascalCase、方法/字段 camelCase、常量 UPPER_SNAKE_CASE。
8. 返回布尔的方法/字段用 `isXxx()` / `hasXxx()`。
9. 接口用名词（如 `TrashStore`、`ArchiveRegistry`）；实现类用领域名，不用 `Impl` 后缀。

## 四、结构

10. 字段**私有**，经 getter 或显式方法暴露；不裸暴可变 public 字段。
    公开的 `readonly` 契约字段允许（等价 Java `final`）。
11. 错误用 `Error` 子类 + 明确的 `message`，异常路径显式 `throw`；
    不把「返回 null 表示出错」当隐式约定（有明确语义的可空返回除外）。

## 例外（TS 生态必需，保持原样并写注释说明）

- `zod` schema（`src/core/types.ts` 里若有）、`@Remote` 装饰器、React hooks、`Promise`/`async-await`。
- `src/core/ports.ts` 的 `readonly` 接口字段（等价 Java `final`）。
- 类型守卫 `x is T`、泛型约束（TS 的类型系统能力，Java 没有直接对应，保留）。
