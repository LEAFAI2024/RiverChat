import mongoose from 'mongoose';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { createCompanyMailboxMethods } from './companyMailbox';
import { createPrivateMailboxMethods } from './privateMailbox';
import { createMailboxWriteFence } from './mailboxWriteFence';

describe('mailbox repository model registration', () => {
  it('registers company, private, address-claim and write-fence models without prior createModels', () => {
    const database = new mongoose.Mongoose();

    createCompanyMailboxMethods(database);
    createPrivateMailboxMethods(database, async () => true);
    createMailboxAddressClaimMethods(database);
    createMailboxWriteFence(database);

    expect(database.models.CompanyMailbox).toBeDefined();
    expect(database.models.PrivateMailbox).toBeDefined();
    expect(database.models.MailboxAddressClaim).toBeDefined();
    expect(database.models.MailboxWriteFence).toBeDefined();
  });
});
