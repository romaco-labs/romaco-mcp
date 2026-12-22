function latestTool(messages, name) {
  return [...messages].reverse().find((message) => message.role === 'tool' && message.name === name);
}

/** Deterministic offline model double for catalog-backed template selection. */
export class TemplateDiscoveryModel {
  async complete({ messages }) {
    const catalog = latestTool(messages, 'romaco_list_templates');
    if (!catalog) {
      return {
        toolCalls: [{
          id: 'list-drawing-templates',
          name: 'romaco_list_templates',
          arguments: { category: 'fibonacci' },
        }],
      };
    }

    const envelope = catalog.result?.structuredContent;
    if (envelope?.status === 'error' || !Array.isArray(envelope?.data?.templates)) {
      throw new Error('Template catalog evidence is unavailable.');
    }
    const selected = envelope.data.templates.find((template) =>
      template.name.toLowerCase() === 'fibretracement'
      && template.category === 'fibonacci'
      && /fibonacci retracement/i.test(template.description),
    );
    if (!selected || !Number.isInteger(selected.points)) {
      throw new Error('Fibonacci retracement template descriptor was not found.');
    }

    return {
      finalText:
        `Template: ${selected.name}. ` +
        `Required points: ${selected.points}. ` +
        `Category: ${selected.category}.`,
    };
  }
}
