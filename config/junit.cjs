const path = require('node:path');
const getOptions = require('jest-junit/utils/getOptions');
const getOutputPath = require('jest-junit/utils/getOutputPath');
const junit = require('jest-junit');

function validateOutputPath(outputPath) {
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|:|$)/i;
  const components = outputPath.split(/[\\/]/);
  if (components.some((component) => reserved.test(component.replace(/[ .]+$/, '')))) {
    throw new Error(`JUnit output uses a Windows reserved name: ${outputPath}. Choose a regular XML report path; use Jest --silent to suppress console output.`);
  }
  return outputPath;
}

async function processResults(results) {
  const options = getOptions.options();
  const outputPath = await getOutputPath(options, null);
  validateOutputPath(path.resolve(outputPath));
  return junit(results);
}

function guardedJUnit(resultsOrConfig, reporterOptions) {
  if (!new.target) {
    return processResults(resultsOrConfig);
  }
  const reporter = new junit(resultsOrConfig, reporterOptions);
  this.onTestResult = reporter.onTestResult.bind(reporter);
  this.onRunComplete = async (contexts, results) => {
    const options = getOptions.options(reporterOptions);
    const outputPath = await getOutputPath(options, resultsOrConfig.rootDir);
    validateOutputPath(path.resolve(outputPath));
    return reporter.onRunComplete(contexts, results);
  };
}

module.exports = guardedJUnit;
module.exports.validateOutputPath = validateOutputPath;
