// Google Gemini CLI: ~/.gemini (or GEMINI_CLI_HOME/.gemini). settings.json holds MCP servers,
// sometimes with tokens in their headers or env; those are cut into the vault like any other secret.
import path from 'node:path';

export default {
  id: 'gemini',
  name: 'Gemini CLI',
  install: 'npm install -g @google/gemini-cli',
  bin: 'gemini',
  dirs: env => [{
    dir: path.join(env.vars.GEMINI_CLI_HOME || env.home, '.gemini'),
    rules: [
      ['oauth_creds.json', 'login', { note: 'Gemini CLI Google sign-in' }],
      ['google_accounts.json', 'login', { note: 'Gemini CLI Google account' }],
      ['.env', 'login', { note: 'Gemini API key' }],
      ['settings.json', 'config'], ['trustedFolders.json', 'config'],
      ['GEMINI.md', 'memory'],
      ['commands/', 'config'], ['policies/', 'config'], ['extensions/', 'config'], ['skills/', 'skill'],
      ['tmp/', 'history'],
      ['history/', 'state'], ['projects.json', 'state'], ['projects.json.*', 'state'], ['installation_id', 'state'],
      ['user_id', 'state'], ['antigravity/', 'state'],
    ],
  }],
  files: () => [],
  logins: ['Gemini CLI (run `gemini` and sign in, or set GEMINI_API_KEY)'],
};
