import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

export function updateProjectSchema(source) {
  const schema = /((?:const|var) projectSchema = z[\s\S]*?)(?=(?:const|var) projectsResponseSchema)/;
  const match = source.match(schema);
  if (!match) throw new Error('PROJECT_SCHEMA_NOT_FOUND');
  if (match[1].includes('filexEnabled: z.boolean()')) return source;
  const updated = match[1].replace(
    /(sourceScope: z\.enum\(\[['"]membership_observation['"], ['"]authoritative_directory['"]\]\),)/,
    '$1\n\tfilexEnabled: z.boolean(),',
  );
  if (updated === match[1]) throw new Error('PROJECT_SCHEMA_CONTRACT_CHANGED');
  return source.replace(match[1], updated);
}

if (process.argv[1]?.endsWith('apply-projects-schema.mjs')) {
  const root = process.argv[2] ?? '/app';
  const serverAssets = `${root}/dist/server/assets`;
  const bundles = readdirSync(serverAssets).filter((file) =>
    /^whatsappCompanyLines-.*\.js$/.test(file),
  );
  const targets = [
    `${root}/src/server/whatsappCompanyLines.ts`,
    ...bundles.map((file) => `${serverAssets}/${file}`),
  ];
  if (bundles.length !== 1) throw new Error('PROJECT_SERVER_BUNDLE_AMBIGUOUS');
  for (const path of targets) {
    const source = readFileSync(path, 'utf8');
    writeFileSync(path, updateProjectSchema(source));
  }
}
