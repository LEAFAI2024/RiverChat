const express = require('express');
const supertest = require('supertest');
const jwt = require('jsonwebtoken');
const { Passport } = require('passport');
const { Strategy, ExtractJwt } = require('passport-jwt');
const { createFilexRealtimeAuthenticator } = require('@librechat/api');

it('reuses the real JWT strategy for current user role, expiry and bearer retirement', async () => {
  const passport = new Passport();
  const secret = 'isolated-filex-authentication-test-only';
  let retired = false;
  let role = 'USER';
  passport.use(
    new Strategy(
      {
        jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
        secretOrKey: secret,
      },
      (_payload, done) => done(null, retired ? false : { _id: 'test-user', role }),
    ),
  );
  const authenticate = createFilexRealtimeAuthenticator(passport);
  let retainedRequest;
  const app = express();
  app.get('/mint', passport.authenticate('jwt', { session: false }), (req, res) => {
    retainedRequest = req;
    res.sendStatus(204);
  });
  const token = jwt.sign({ id: 'test-user' }, secret, { expiresIn: 60 });
  await supertest(app).get('/mint').auth(token, { type: 'bearer' }).expect(204);
  role = 'BLOCKED';
  await expect(authenticate(retainedRequest)).resolves.toMatchObject({ role: 'BLOCKED' });
  retired = true;
  await expect(authenticate(retainedRequest)).resolves.toBeNull();
  retired = false;
  retainedRequest.headers.authorization = `Bearer ${jwt.sign({ id: 'test-user', exp: 1 }, secret)}`;
  await expect(authenticate(retainedRequest)).resolves.toBeNull();
});
