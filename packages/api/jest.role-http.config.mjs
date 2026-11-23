import path from 'node:path';
import config from './jest.config.mjs';

// Resolve both workspace sources directly so the integration test cannot use stale package builds.
export default {
  ...config,
  resolver: path.resolve(import.meta.dirname, 'jest.role-http.resolver.cjs'),
  moduleNameMapper: {
    '^@librechat/data-schemas$': '<rootDir>/../data-schemas/src/index.ts',
    '^librechat-data-provider$': '<rootDir>/../data-provider/src/index.ts',
    '^@src/(.*)$': '<rootDir>/src/$1',
  },
  transformIgnorePatterns: [
    '/node_modules/(?!@langchain/langgraph|@langchain/langgraph-checkpoint|@langchain/langgraph-sdk|@mistralai/mistralai|@modelcontextprotocol/ext-apps|domelementtype|domhandler|dom-serializer|domutils|entities|htmlparser2|sanitize-html|uuid|mdast-util-|micromark|decode-named-character-reference|devlop|longest-streak|unist-util-|zwitch|character-(?:entities|reference)|parse-entities|stringify-entities|is-(?:alphanumerical|alphabetical|decimal|hexadecimal)|ccount|markdown-table|escape-string-regexp)',
  ],
};
