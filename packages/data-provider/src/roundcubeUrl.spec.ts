import { roundcubeUrlSchema } from './config';

describe('roundcubeUrlSchema', () => {
  it.each(['https://mail.example.com/', 'http://127.0.0.1:33095/', 'http://localhost:33095/'])(
    'accepts %s',
    (url) => expect(roundcubeUrlSchema.safeParse(url).success).toBe(true),
  );

  it.each(['bad', 'http://mail.example.com/', 'https://name:secret@mail.example.com/'])(
    'rejects %s',
    (url) => expect(roundcubeUrlSchema.safeParse(url).success).toBe(false),
  );
});
