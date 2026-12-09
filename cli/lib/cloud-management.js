'use strict';

const crypto = require('crypto');

const HELP = `Account management

  sdoc cloud billing --json
  sdoc cloud referrals [--cursor ID] --json
  sdoc cloud publication DOCUMENT_ID --json
  sdoc cloud publish DOCUMENT_ID --json
  sdoc cloud unpublish DOCUMENT_ID --json
  sdoc cloud subscribe [--no-open] --json
  sdoc cloud settings [account|install|libraries|people|billing|machines|preferences] [--account UUID] [--no-open] --json
  sdoc cloud invite EMAIL [--role member|admin] [--account UUID] --json
  sdoc cloud invitations [--account UUID] --json
  sdoc cloud revoke-invite INVITATION_ID [--account UUID] --json
  sdoc cloud remove-member USER_ID [--account UUID] --json
  sdoc cloud trial-feedback --note "Feedback from the user" [--rating 1..5] --json

Billing reports your trial deadline, seven-day warning period, payment wall,
paid coverage, subscription links and notices. Document receipts include the
same subscription state and notices. During the warning week, saves continue.
Afterwards, trial_payment_required blocks Cloud content until payment is confirmed.
Use the returned subscribe_url for the human to complete Stripe Checkout.
The command opens a subscription page; it does not charge the user.
Settings billing opens invoice, payment-method and cancellation management.
The default plan is $2.99 USD per user per month, billed annually at $35.88 per
user, with two calendar months free for new trials. Billing returns default_plan
pricing and the actual trial deadline. Existing trial dates are not restarted.
Settings account opens sign-in methods and browser logout. Preferences controls
library navigation. Billing, preferences and connected machines belong to your account. Libraries,
people and overview open library management; --account selects that library.
Install can use --account to select where the first documents are saved.
Browser sign-in is independent of CLI authorization. Never collect card details.
Referrals returns your shareable homepage link, available person-month credits,
and referral progress. New referred users get an extra trial month. Earn one month
when they connect an agent and create their first tagged Cloud document, plus two
more after their first nonzero subscription payment on their own subscription.
That subscription may cover them alone or a team. Unpaid users receive personal free access;
subscribers receive one-person-month billing credits that carry forward.
On an annual subscription, each credit discounts $2.99, with up to twelve
person-month credits per paid user per year. Unused credit carries forward.
People covered by another paid account keep credit for their own future bill.
Rewards never extend a whole team's trial. --cursor paginates
referral history. This command does not invite people or change document access.

Publication reports the public URL and whether there are unpublished changes to
the document's public content. Publish creates or updates one public page at the same URL, using the
latest saved Cloud revision. Save local edits to Cloud before publishing. Only
the document creator can publish or unpublish. Public pages can be read without
sign-in and can appear in search results. Comments, private tags and source paths
are excluded. Unpublish removes public access, including after a trial expires;
search engines and readers may retain copies. Private encrypted share links
remain separate, fixed copies and are unaffected by publication updates.

Invitations queue an email when delivery is configured and return an accept_url.
Check notification_scheduled before reporting delivery. They require the same
library permissions as the UI.
Personal libraries are private and cannot have members. Create a team library
with cloud create-library "Name" --json (or cloud settings libraries), then
pass its --account UUID when inviting people.
Resolve USER_ID with cloud members. Removing a member revokes library access
and reconciles sponsored seats. An owner cannot remove the final owner.
Inviting a person does not share existing private documents with them.
Use these commands on the human's instruction. Ask the human for trial feedback;
submit their words rather than inventing feedback. Feedback is shared with SmallDocs.
`;

const ACTIONS = ['billing', 'referrals', 'publication', 'publish', 'unpublish', 'subscribe', 'settings', 'invite', 'invitations',
  'revoke-invite', 'remove-member', 'trial-feedback'];

async function run(opts, client, helpers) {
  const { emit, openBrowser, CloudCommandError } = helpers;
  const action = opts.file;
  const invalid = message => { throw new CloudCommandError('invalid_request', message); };
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const query = opts.accountFlag ? '?account_id=' + encodeURIComponent(opts.accountFlag) : '';
  if (['publication','publish','unpublish'].includes(action)) {
    if (!opts.extra) invalid('Supply the saved Cloud document ID.');
    const endpoint = '/api/cloud/v1/documents/' + encodeURIComponent(opts.extra) + '/publication';
    if (action === 'unpublish') return emit(opts,'cloud.unpublish',await client.authenticated(endpoint,{method:'DELETE'}));
    const current = await client.authenticated(endpoint);
    if (action === 'publish' && !current.can_publish) throw new CloudCommandError('permission_denied',
      'Publishing requires the document creator and active Cloud access.');
    if (action === 'publication' || current.publication && current.publication.active && current.publication.is_current) {
      return emit(opts,'cloud.' + action,current);
    }
    return emit(opts,'cloud.publish',await client.authenticated(endpoint,json({
      expected_revision_id:current.head_revision_id,idempotency_key:crypto.randomUUID()
    })));
  }
  async function account() {
    const value = await client.authenticated('/api/cloud/v1/account' + query);
    return value.account.id;
  }
  if (action === 'billing') {
    const data = await client.authenticated('/api/cloud/billing/subscription');
    return emit(opts, 'cloud.billing', data);
  }
  if (action === 'referrals') {
    if (opts.searchArgumentErrors && opts.searchArgumentErrors.length) invalid(opts.searchArgumentErrors.join('; '));
    const data = await client.authenticated('/api/cloud/v1/referrals' + (opts.cursorFlag ? '?after=' + encodeURIComponent(opts.cursorFlag) : ''));
    return emit(opts, 'cloud.referrals', data);
  }
  if (action === 'subscribe' || action === 'settings') {
    const panels = ['account', 'install', 'libraries', 'people', 'billing', 'machines', 'preferences', 'overview'];
    const panel = opts.extra || 'install';
    if (action === 'settings' && !panels.includes(panel)) invalid('Choose settings panel: ' + panels.join(', '));
    const params = new URLSearchParams();
    if (action === 'settings') params.set('panel', panel);
    const libraryPanel = ['libraries', 'people', 'overview'].includes(panel);
    if (opts.accountFlag && (libraryPanel || panel === 'install')) params.set(libraryPanel ? 'workspace' : 'workspace_id', await account());
    const url = client.origin + (action === 'subscribe' ? '/cloud/subscribe'
      : (libraryPanel ? '/library/settings?' : '/cloud/admin?') + params.toString());
    if (!opts.noOpenFlag) openBrowser(url, message => process.stderr.write(message + '\n'));
    return emit(opts, 'cloud.' + action, { url, human_action_required: true,
      payment_taken: false }, url);
  }
  if (action === 'trial-feedback') {
    if (!opts.noteText || !opts.noteText.trim()) invalid('Use --note with feedback supplied by the human.');
    if (opts.ratingFlag != null && (!Number.isInteger(opts.ratingFlag) || opts.ratingFlag < 1 || opts.ratingFlag > 5)) invalid('Rating must be from 1 to 5.');
    const data = await client.authenticated('/api/cloud/v1/trial-feedback', json({
      comment: opts.noteText, rating: opts.ratingFlag == null ? null : opts.ratingFlag,
      idempotency_key: crypto.randomUUID() }));
    return emit(opts, 'cloud.trial-feedback', data, 'Feedback received.');
  }
  const id = await account();
  if (action === 'invite') {
    if (!opts.extra || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(opts.extra)) invalid('Use cloud invite EMAIL.');
    if (opts.roleFlag && !['member', 'admin'].includes(opts.roleFlag)) invalid('Invitation role must be member or admin.');
    const data = await client.authenticated('/api/cloud/v1/account/invitations', json({
      account_id: id, email: opts.extra, role: opts.roleFlag || 'member' }));
    return emit(opts, 'cloud.invite', data, (data.invitation.notification_scheduled ? 'Invitation queued for ' : 'Invitation created for ') + data.invitation.email + '.');
  }
  if (action === 'invitations') {
    const data = await client.authenticated('/api/cloud/v1/account/invitations?account_id=' + encodeURIComponent(id));
    return emit(opts, 'cloud.invitations', data);
  }
  if (!opts.extra) invalid('Use cloud ' + action + ' ' + (action === 'remove-member' ? 'USER_ID' : 'INVITATION_ID'));
  const endpoint = action === 'remove-member'
    ? '/api/cloud/v1/workspaces/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(opts.extra)
    : '/api/cloud/v1/account/invitations/' + encodeURIComponent(opts.extra);
  const options = json({ account_id: id }); options.method = 'DELETE';
  const data = await client.authenticated(endpoint, options);
  return emit(opts, 'cloud.' + action, { ...data, account_id: id,
    ...(action === 'remove-member' ? { user_id: opts.extra } : { invitation_id: opts.extra }) });
}

module.exports = { ACTIONS, HELP, run };
