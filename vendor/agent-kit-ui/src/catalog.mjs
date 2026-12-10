/** Build wire schema from a host catalog, without importing its renderer or product data. */
export function catalogSchema(catalog, {maxItems = 40, maxChildren = 12} = {}) {
  return {type: 'array', maxItems, items: {anyOf: Object.entries(catalog).map(([type, def]) => ({
    type: 'object', additionalProperties: false,
    properties: {id: {type: 'string'}, type: {const: type}, ...def.props,
      ...(def.children ? {children: {type: 'array', items: {type: 'string'}, maxItems: maxChildren}} : {})},
    required: ['id', 'type', ...(def.required ?? [])]
  }))}};
}
export function catalogGuide(catalog, format) {
  return Object.entries(catalog).map(([type, def]) => format(type, def)).join('\n');
}
