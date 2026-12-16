// n8n's official lint rules for community nodes, mirroring the config of `@n8n/scan-community-package`
// (the verification scanner) and `n8n-node lint`:
//  - @n8n/eslint-plugin-community-nodes `recommended`
//  - eslint-plugin-n8n-nodes-base `community` (package.json), `credentials` and `nodes` rule sets,
//    with the same off-overrides the scanner uses.
import { n8nCommunityNodesPlugin } from '@n8n/eslint-plugin-community-nodes';
import n8nNodesBase from 'eslint-plugin-n8n-nodes-base';
import tseslint from 'typescript-eslint';

export default [
  { ignores: ['dist/**', 'node_modules/**', 'test/**', 'scripts/**', 'vitest.config.mts', 'eslint.config.mjs', 'tsconfig.json'] },
  n8nCommunityNodesPlugin.configs.recommended,
  { rules: { 'no-console': 'error' } },
  { plugins: { 'n8n-nodes-base': n8nNodesBase } },
  { files: ['package.json'], rules: { ...n8nNodesBase.configs.community.rules } },
  {
    files: ['credentials/**/*.ts'],
    rules: {
      ...n8nNodesBase.configs.credentials.rules,
      // Not valid for community nodes ("only applicable to nodes in the main repository").
      'n8n-nodes-base/cred-class-field-documentation-url-miscased': 'off',
      // The community-nodes credential-password-field rule is more accurate.
      'n8n-nodes-base/cred-class-field-type-options-password-missing': 'off',
    },
  },
  {
    files: ['nodes/**/*.ts'],
    rules: {
      ...n8nNodesBase.configs.nodes.rules,
      // Inputs and outputs use the NodeConnectionTypes enum (required by node-connection-type-literal), not "main".
      'n8n-nodes-base/node-class-description-inputs-wrong-regular-node': 'off',
      'n8n-nodes-base/node-class-description-outputs-wrong': 'off',
      // A maximum is legitimate when the API has one (e.g. width/height ≤ 8000, fps ≤ 30).
      'n8n-nodes-base/node-param-type-options-max-value-present': 'off',
    },
  },
  { files: ['**/*.json'], languageOptions: { parser: tseslint.parser } },
  { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser, parserOptions: { sourceType: 'module' } } },
];
