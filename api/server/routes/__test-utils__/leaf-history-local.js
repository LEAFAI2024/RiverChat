function requireLocal(req) {
  if (req.user?.provider === 'leaf') {
    throw new Error('This non-LEAF regression fixture cannot authorize a LEAF principal');
  }
}

module.exports = {
  authorizeMessageMutation: jest.fn(async (req) => {
    requireLocal(req);
    return true;
  }),
  history: {
    prepare: (req, _res, next) => {
      requireLocal(req);
      next();
    },
    ids: (req) => {
      requireLocal(req);
      return undefined;
    },
    permits: (req) => {
      requireLocal(req);
      return true;
    },
    verify: async (req) => {
      requireLocal(req);
      return true;
    },
  },
};
