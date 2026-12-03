import { writeFileSync } from 'node:fs';

// The Preview deployment for this branch must always use the isolated
// Development Supabase project, regardless of Vercel Preview env vars.
const gitBranch = process.env.VERCEL_GIT_COMMIT_REF || '';
const DEVELOPMENT_BRANCHES = new Set([
  'kpi-evaluasi-jabatan',
  'feature/sop-progress-workflow'
]);
const isDevelopmentBranch = DEVELOPMENT_BRANCHES.has(gitBranch);

const developmentConfig = {
  SUPABASE_URL: 'https://cbqqyclmlqlmackmzjfa.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_ol6HwTxPuIv77HJIkplqcA_7AaSo6FR',
  FORCE_LOCAL: false
};

const url = isDevelopmentBranch
  ? developmentConfig.SUPABASE_URL
  : process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const key = isDevelopmentBranch
  ? developmentConfig.SUPABASE_ANON_KEY
  : process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const forceLocal = isDevelopmentBranch
  ? false
  : /^(1|true|yes)$/i.test(process.env.VITE_FORCE_LOCAL || '');

const js = `window.APP_CONFIG = ${JSON.stringify({
  SUPABASE_URL: url,
  SUPABASE_ANON_KEY: key,
  FORCE_LOCAL: forceLocal
}, null, 2)};\n`;

writeFileSync('config.js', js, 'utf8');
console.log(
  isDevelopmentBranch
    ? 'Development branch browser config generated.'
    : url && key
      ? 'Supabase browser config generated from deployment environment.'
      : 'No Supabase variables found; build will use local/offline mode.'
);
