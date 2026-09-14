export interface DrawingTemplateDefinition {
  name: string;
  pointCount: number | null;
}

export interface DrawingTemplateDescriptor extends DrawingTemplateDefinition {
  category: string;
  description: string;
}

/** Discovery boundary for chart-owned drawing templates. */
export interface DrawingTemplateCatalogPort {
  findByName(name: string): DrawingTemplateDefinition | undefined;
}

export interface DrawingTemplateDiscoveryPort {
  list(): readonly DrawingTemplateDescriptor[];
}
