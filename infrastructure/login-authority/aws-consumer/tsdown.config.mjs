import path from 'node:path';
import { defineConfig } from 'tsdown';
const api = process.env.AWS_API_SOURCE_ROOT;
if (!api || !path.isAbsolute(api)) throw new Error('AWS_API_SOURCE_ROOT must name an absolute candidate API path');
const entry = (file) => path.join(api, 'src', file);
export default defineConfig({
  entry: {index:entry('index.ts'),telemetry:entry('telemetry.ts'),credentials:entry('credentials.ts'),'leaf/work/sql-worker':entry('leaf/work/sql-worker.ts'),'agents/files/edit-worker':entry('agents/files/edit-worker.ts')},
  tsconfig:path.join(api,'tsconfig.json'),dts:false,format:['cjs'],platform:'node',outDir:path.join(api,'auth-only-dist'),sourcemap:true,
  deps:{neverBundle:(id)=>!id.startsWith('.')&&!id.startsWith('~')&&!path.isAbsolute(id)},
});
