// 由 crossplug 生成的 typebox 最小垫片：只实现 schema 构造所需子集，
// 运行时对象形态与 typebox 一致（大写 type 字段），供桥接器识别。
function kind(t, props) { const s = { type: t, ...props }; return s; }
export const Type = {
  Object: (properties = {}, options = {}) => kind("Object", { properties, required: options.required || [], additionalProperties: options.additionalProperties }),
  Array: (items, options = {}) => kind("Array", { items, ...(options.description ? { description: options.description } : {}) }),
  String: (options = {}) => kind("String", { ...(options.description ? { description: options.description } : {}) }),
  Number: (options = {}) => kind("Number", { ...(options.description ? { description: options.description } : {}) }),
  Integer: (options = {}) => kind("Integer", { ...(options.description ? { description: options.description } : {}) }),
  Boolean: (options = {}) => kind("Boolean", { ...(options.description ? { description: options.description } : {}) }),
  Null: () => kind("Null", {}),
  Any: () => kind("Any", {}),
  Unknown: () => kind("Any", {}),
  Literal: (value) => kind("Literal", { const: value }),
  Union: (anyOf) => kind("Union", { anyOf }),
  Optional: (inner) => kind("Optional", { anyOf: [inner] }),
  Record: (key, value) => kind("Object", { properties: {}, additionalProperties: true }),
};
