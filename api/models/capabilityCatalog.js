const mongoose = require('mongoose');
const { createCapabilityCatalogMethods } = require('@librechat/data-schemas');

module.exports = createCapabilityCatalogMethods(mongoose);
