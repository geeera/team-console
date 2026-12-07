// The team config (#688, ADR 0009): its client, the complete draft a save is built from, and the Settings › Team
// address. Settings › Team and the graph's quick edit (#1156) both write through `TeamConfigClient.save`.
export * from './lib/team-config.client';
export * from './lib/team-draft';
export * from './lib/team-config-url';
export * from './lib/team-model';
