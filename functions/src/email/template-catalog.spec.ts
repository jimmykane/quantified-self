import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
    type EmailTemplateCatalogEntry,
    COROS_DELIVERY_UPDATE_TEMPLATE_ID,
    DEVELOPMENT_UPDATE_TEMPLATE_ID,
    EMAIL_PARTIAL_CATALOG,
    LOCAL_EMAIL_TEMPLATE_CATALOG,
    MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG,
    MCP_CONNECTION_UPDATE_TEMPLATE_ID,
    REFRESHED_EMAIL_TEMPLATE_CATALOG,
    selectRefreshedTemplates,
    selectSeedableTemplates,
} from './template-catalog';
import { loadEmailTemplateSeedDocuments } from './template-loader';

const TEMPLATE_ROOT = path.resolve(__dirname, '../../templates');
const DEVELOPMENT_UPDATE_SHA256 = 'ed314b23f798fe710a0c88b83346689948365478cd5c993c63494f2c1cc77f26';

function readTemplate(relativePath: string): string {
    return fs.readFileSync(path.join(TEMPLATE_ROOT, relativePath), 'utf8');
}

function createHandlebarsEnvironment(kind: 'html' | 'text'): typeof Handlebars {
    const environment = Handlebars.create();

    for (const partial of EMAIL_PARTIAL_CATALOG) {
        environment.registerPartial(partial.id, readTemplate(kind === 'html' ? partial.htmlFile : partial.textFile));
    }

    return environment;
}

function expectNoUnresolvedHandlebars(rendered: string): void {
    expect(rendered).not.toMatch(/{{[^}]+}}/);
}

function expectValidRenderedUrls(html: string): void {
    const urls = Array.from(html.matchAll(/(?:href|src)="([^"]+)"/g), match => match[1]);
    expect(urls.length).toBeGreaterThan(0);

    for (const value of urls) {
        const parsed = new URL(value);
        expect(['https:', 'mailto:']).toContain(parsed.protocol);
    }
}

describe('refreshed email template catalog', () => {
    it('contains the approved template IDs and exact subjects', () => {
        expect(Object.fromEntries(REFRESHED_EMAIL_TEMPLATE_CATALOG.map(template => [template.id, template.subject]))).toEqual({
            account_inactivity_warning: 'Action required: Sign in within 30 days to prevent account deletion',
            account_inactivity_final_reminder: 'Final reminder: Sign in to prevent account deletion',
            registration_welcome: 'Welcome to Quantified Self — a note from Dimitrios',
            welcome_email: 'Your {{role}} membership is active',
            subscription_upgrade: 'You’re now on {{new_role}}',
            subscription_downgrade: 'Your membership is now {{new_role}}',
            subscription_cancellation: 'Your {{role}} membership will end on {{expiration_date}}',
            subscription_time_gift: 'We’ve added {{gifted_period_label}} to your {{role}} membership',
            subscription_expiring_soon: 'Reminder: your {{role}} membership ends on {{expiration_date}}',
            account_deleted_confirmation: 'Your Quantified Self account has been deleted',
        });
    });

    it('compiles every subject, HTML body, plaintext body, and partial for every preview case', () => {
        const htmlEnvironment = createHandlebarsEnvironment('html');
        const textEnvironment = createHandlebarsEnvironment('text');

        for (const partial of EMAIL_PARTIAL_CATALOG) {
            expect(() => htmlEnvironment.compile(readTemplate(partial.htmlFile), { strict: true })({})).not.toThrow();
            expect(() => textEnvironment.compile(readTemplate(partial.textFile), { strict: true })({})).not.toThrow();
        }

        for (const template of LOCAL_EMAIL_TEMPLATE_CATALOG) {
            const htmlSource = readTemplate(template.htmlFile);
            const textSource = readTemplate(template.textFile);

            if (template.id !== 'marketing_campaign') {
                expect(htmlSource).not.toContain('{{{');
                expect(textSource).not.toContain('{{{');
            }

            for (const preview of template.previewCases) {
                const subject = Handlebars.compile(template.subject, { strict: true })(preview.data);
                const html = htmlEnvironment.compile(htmlSource, { strict: true })(preview.data);
                const text = textEnvironment.compile(textSource, { strict: true })(preview.data);

                expectNoUnresolvedHandlebars(subject);
                expectNoUnresolvedHandlebars(html);
                expectNoUnresolvedHandlebars(text);
                expect(html).toContain('<!doctype html>');
                expect(html).toContain('</html>');
                expect(text).not.toMatch(/<[^>]+>/);
                expectValidRenderedUrls(html);
            }
        }
    });

    it('renders trial, paid, conditional device-sync, and unknown-role variants correctly', () => {
        const htmlEnvironment = createHandlebarsEnvironment('html');

        const render = (templateId: string, previewName: string): string => {
            const template = REFRESHED_EMAIL_TEMPLATE_CATALOG.find(entry => entry.id === templateId)!;
            const preview = template.previewCases.find(entry => entry.name === previewName)!;

            return htmlEnvironment.compile(readTemplate(template.htmlFile), { strict: true })(preview.data);
        };

        expect(render('welcome_email', 'basic-trial')).toContain('trial has started');
        expect(render('welcome_email', 'pro-paid')).toContain('independent, privacy-first development');
        const registrationWelcome = render('registration_welcome', 'named-user');
        expect(registrationWelcome).toContain('People come to the platform for different reasons');
        expect(registrationWelcome).toContain('make it useful on your own terms');
        expect(registrationWelcome).toContain('I’d be glad to hear what would make Quantified Self most valuable to you.');
        expect(registrationWelcome).toContain('If you could ask your training history one question, what would it be?');
        expect(registrationWelcome).not.toContain('complete training history');
        expect(registrationWelcome).toContain('have a feature request');
        expect(registrationWelcome).toContain('I read every reply personally');
        expect(registrationWelcome).toContain('>quantified-self.io</a>');
        expect(registrationWelcome).not.toContain('Open Quantified Self');
        expect(registrationWelcome).not.toMatch(/\btrack(?:ing)?\b/i);
        expect(render('subscription_downgrade', 'pro-to-basic')).toContain('Device sync is not included');
        expect(render('subscription_downgrade', 'basic-to-free')).not.toContain('Device sync is not included');
        expect(render('subscription_downgrade', 'unknown-role')).not.toContain('Up to');
        const subscriptionGift = render('subscription_time_gift', 'basic-three-months');
        expect(subscriptionGift).toContain('<strong>3 months</strong> of complimentary Basic access');
        expect(subscriptionGift).toContain('30 November 2026');
        expect(subscriptionGift).toContain('Best regards,<br>Your Quantified Self Team');
        expect(readTemplate('subscription_time_gift.txt.hbs')).toContain(
            'Best regards,\nYour Quantified Self Team'
        );
        expect(subscriptionGift).not.toContain('internal reason');
    });

    it('renders the manual COROS campaign in founder voice with general-availability route copy', () => {
        const htmlEnvironment = createHandlebarsEnvironment('html');

        const template = MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG.find(
            entry => entry.id === COROS_DELIVERY_UPDATE_TEMPLATE_ID
        )!;

        const render = (previewName: string): string => {
            const preview = template.previewCases.find(entry => entry.name === previewName)!;

            return htmlEnvironment.compile(readTemplate(template.htmlFile), { strict: true })(preview.data);
        };

        const generalAvailability = render('general-availability');
        expect(generalAvailability).toContain('Upload a GPX or FIT route directly to COROS');
        expect(generalAvailability).toContain('I read every reply personally');
        expect(generalAvailability).toContain('Founder, Quantified Self');
        expect(generalAvailability).toContain('because COROS is connected to your Quantified Self account');
        expect(generalAvailability).not.toContain('you opted in to marketing updates');
        expect(generalAvailability).not.toMatch(/\bpilot\b/i);
    });

    it('renders the manual MCP connection update as a service notice with the required recovery steps', () => {
        const htmlEnvironment = createHandlebarsEnvironment('html');

        const template = MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG.find(
            entry => entry.id === MCP_CONNECTION_UPDATE_TEMPLATE_ID
        )!;

        const preview = template.previewCases.find(entry => entry.name === 'active-pro-member')!;
        const html = htmlEnvironment.compile(readTemplate(template.htmlFile), { strict: true })(preview.data);
        const text = Handlebars.compile(readTemplate(template.textFile), { strict: true })(preview.data);

        expect(template.subject).toBe('Reconnect your Quantified Self ChatGPT app');
        expect(html).toContain('select <strong>Manage</strong>');
        expect(html).toContain('Select <strong>Delete</strong> and confirm');
        expect(html).toContain('Create it again with Quantified Self’s MCP server URL');
        expect(html).toContain('Scan the available tools');
        expect(text).toContain('select Manage');
        expect(text).toContain('service update about the Quantified Self ChatGPT connection');
        expect(text).not.toMatch(/Pro membership/i);
        expect(text).not.toMatch(/\bmarketing\b/i);
    });

    it('uses fluid shells that do not depend on media-query support at narrow widths', () => {
        expect(readTemplate('partials/email_transactional_header.hbs')).toContain('class="email-shell" width="100%"');
        expect(readTemplate('partials/email_founder_header.hbs')).toContain('class="letter" width="100%"');
    });

    it('renders compact campaign gutters without changing onboarding email spacing', () => {
        const environment = createHandlebarsEnvironment('html');
        const campaign = MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG.find(entry => entry.id === 'marketing_campaign')!;
        const welcome = REFRESHED_EMAIL_TEMPLATE_CATALOG.find(entry => entry.id === 'registration_welcome')!;
        const render = (template: EmailTemplateCatalogEntry) => environment.compile(readTemplate(template.htmlFile), { strict: true })(template.previewCases[0].data);
        const campaignDocument = new JSDOM(render(campaign)).window.document;
        const welcomeDocument = new JSDOM(render(welcome)).window.document;

        expect(campaignDocument.querySelector('style')?.textContent).toContain('.letter-gutter { padding:0 !important; }');
        expect(campaignDocument.querySelector('style')?.textContent).toContain('.letter-body { padding:24px 16px !important; }');
        expect(campaignDocument.querySelector('style')?.textContent).toContain('.letter-footer { padding:0 16px 24px !important; }');
        expect(campaignDocument.querySelector('.letter-gutter')?.getAttribute('style')).toContain('padding:24px 12px');
        expect(campaignDocument.querySelector('.letter-body')?.getAttribute('style')).toContain('padding:44px 42px');
        expect(campaignDocument.querySelector('.letter-footer')?.getAttribute('style')).toContain('padding:0 42px 36px');
        expect(welcomeDocument.querySelector('style')?.textContent).toContain('.letter-body { padding:32px 22px !important; }');
        expect(welcomeDocument.querySelector('style')?.textContent).not.toContain('.letter-footer');
        expect(welcomeDocument.querySelector('.letter-body')?.getAttribute('style')).toContain('padding:44px 42px');
    });

    it('keeps the transactional footer aligned with the product positioning', () => {
        const tagline = 'Quantified Self · Your training data, connected and in context';

        expect(readTemplate('partials/email_transactional_footer.hbs')).toContain(tagline);
        expect(readTemplate('partials/email_transactional_footer.txt.hbs')).toContain(tagline);
    });

    it('allowlists refreshed templates and always excludes development_update from seeding', () => {
        expect(selectRefreshedTemplates().some(template => template.id === DEVELOPMENT_UPDATE_TEMPLATE_ID)).toBe(false);
        expect(() => selectRefreshedTemplates([DEVELOPMENT_UPDATE_TEMPLATE_ID])).toThrow(/intentionally excluded/);
        expect(selectSeedableTemplates()).toEqual(REFRESHED_EMAIL_TEMPLATE_CATALOG);
        expect(selectSeedableTemplates().some(template => template.id === COROS_DELIVERY_UPDATE_TEMPLATE_ID)).toBe(false);
        expect(() => selectSeedableTemplates([DEVELOPMENT_UPDATE_TEMPLATE_ID])).toThrow(/intentionally excluded/);

        const documents = loadEmailTemplateSeedDocuments(TEMPLATE_ROOT);
        expect(documents.some(document => document.id === DEVELOPMENT_UPDATE_TEMPLATE_ID)).toBe(false);
        expect(documents.some(document => document.id === COROS_DELIVERY_UPDATE_TEMPLATE_ID)).toBe(false);
        expect(documents.filter(document => document.data.partial)).toHaveLength(EMAIL_PARTIAL_CATALOG.length - 1);
        expect(documents.filter(document => !document.data.partial)).toHaveLength(REFRESHED_EMAIL_TEMPLATE_CATALOG.length);
        expect(documents.every(document => document.data.html.length > 0 && document.data.text.length > 0)).toBe(true);
    });

    it('renders the inactivity warning with an ordinary login link and no payment requirement', () => {
        const entry = REFRESHED_EMAIL_TEMPLATE_CATALOG.find(template => template.id === 'account_inactivity_warning')!;
        const data = entry.previewCases[0].data;
        const html = createHandlebarsEnvironment('html').compile(readTemplate(entry.htmlFile), { strict: true })(data);
        const text = createHandlebarsEnvironment('text').compile(readTemplate(entry.textFile), { strict: true })(data);

        for (const copy of [html, text]) {
            expect(copy).toContain('more than 12 calendar months');
            expect(copy).toContain('after 30 days unless you sign in');
            expect(copy).toContain('You do not need to buy a subscription');
            expect(copy).toContain('https://quantified-self.io/login');
            expect(copy).toContain('cannot be undone in the app');
        }

        const legacyData = entry.previewCases[1].data;

        for (const [environment, file] of [['html', entry.htmlFile], ['text', entry.textFile]] as const) {
            const copy = createHandlebarsEnvironment(environment).compile(readTemplate(file), { strict: true })(legacyData);
            expect(copy).toContain('more than six months');
            expect(copy).toContain('after 30 days unless you sign in');
        }
    });

    it('renders a final reminder with the original UTC deadline and no new grace period', () => {
        const entry = REFRESHED_EMAIL_TEMPLATE_CATALOG.find(template => template.id === 'account_inactivity_final_reminder')!;
        const data = entry.previewCases[0].data;

        for (const [environment, file] of [['html', entry.htmlFile], ['text', entry.textFile]] as const) {
            const copy = createHandlebarsEnvironment(environment).compile(readTemplate(file), { strict: true })(data);
            expect(copy).toContain('13 December 2026 at 12:00:00 UTC');
            expect(copy).toContain('on or after this deadline');
            expect(copy).toContain('does not extend the original 30-day warning period');
            expect(copy).toContain('You do not need to buy a subscription');
            expect(copy).toContain('https://quantified-self.io/login');
        }

        expect(loadEmailTemplateSeedDocuments(TEMPLATE_ROOT, [entry.id]).map(doc => doc.id)).toEqual([
            'email_transactional_header', 'email_transactional_footer', 'account_inactivity_final_reminder',
        ]);
    });

    it('loads only an explicitly requested refreshed template and its required partials', () => {
        const documents = loadEmailTemplateSeedDocuments(TEMPLATE_ROOT, ['registration_welcome']);

        expect(documents.map(document => document.id)).toEqual([
            'email_founder_header',
            'email_founder_footer',
            'registration_welcome',
        ]);
    });

    it('loads the manual COROS campaign only when explicitly requested', () => {
        const documents = loadEmailTemplateSeedDocuments(TEMPLATE_ROOT, [COROS_DELIVERY_UPDATE_TEMPLATE_ID]);

        expect(documents.map(document => document.id)).toEqual([COROS_DELIVERY_UPDATE_TEMPLATE_ID]);
        expect(documents[0]?.data.subject).toBe('New: send activities and routes to COROS');
        expect(documents[0]?.data.html).toContain('Your COROS connection in Quantified Self can now do more');
        expect(documents[0]?.data.text).toContain('I read every reply personally');
    });

    it('loads the manual MCP connection update only when explicitly requested', () => {
        const documents = loadEmailTemplateSeedDocuments(TEMPLATE_ROOT, [MCP_CONNECTION_UPDATE_TEMPLATE_ID]);

        expect(documents.map(document => document.id)).toEqual([MCP_CONNECTION_UPDATE_TEMPLATE_ID]);
        expect(documents[0]?.data.subject).toBe('Reconnect your Quantified Self ChatGPT app');
        expect(documents[0]?.data.html).toContain('a change to ChatGPT’s custom-app authentication flow');
        expect(documents[0]?.data.text).toContain('No activities, health data, or existing working connections were affected.');
    });

    it('keeps development_update byte-for-byte unchanged', () => {
        const developmentUpdate = readTemplate('development_update.hbs');
        const digest = createHash('sha256').update(developmentUpdate).digest('hex');

        expect(digest).toBe(DEVELOPMENT_UPDATE_SHA256);
    });
});
