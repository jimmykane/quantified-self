import { buildEmailPlanDetails, EMAIL_LINKS } from './config';

export const DEVELOPMENT_UPDATE_TEMPLATE_ID = 'development_update';
export const COROS_DELIVERY_UPDATE_TEMPLATE_ID = 'coros_delivery_update';
export const MCP_CONNECTION_UPDATE_TEMPLATE_ID = 'mcp_connection_update';

export interface EmailTemplatePreviewCase {
    name: string;
    data: Record<string, unknown>;
}

export interface EmailTemplateCatalogEntry {
    id: string;
    subject: string;
    htmlFile: string;
    textFile: string;
    partials: readonly string[];
    previewCases: readonly EmailTemplatePreviewCase[];
}

export interface EmailPartialCatalogEntry {
    id: string;
    htmlFile: string;
    textFile: string;
}

const FREE_PLAN = buildEmailPlanDetails('free');
const BASIC_PLAN = buildEmailPlanDetails('basic');
const PRO_PLAN = buildEmailPlanDetails('pro');

const FREE_AFTER_GRACE = {
    free_activity_description: FREE_PLAN.activity_description,
    free_route_description: FREE_PLAN.route_description,
    free_ai_insights_description: FREE_PLAN.ai_insights_description,
};

const TRANSACTIONAL_PARTIALS = ['email_transactional_header', 'email_transactional_footer'] as const;
const FOUNDER_PARTIALS = ['email_founder_header', 'email_founder_footer'] as const;
const MARKETING_PARTIALS = ['email_founder_header', 'email_marketing_footer'] as const;

export const EMAIL_PARTIAL_CATALOG: readonly EmailPartialCatalogEntry[] = [
    {
        id: 'email_transactional_header',
        htmlFile: 'partials/email_transactional_header.hbs',
        textFile: 'partials/email_transactional_header.txt.hbs',
    },
    {
        id: 'email_transactional_footer',
        htmlFile: 'partials/email_transactional_footer.hbs',
        textFile: 'partials/email_transactional_footer.txt.hbs',
    },
    {
        id: 'email_founder_header',
        htmlFile: 'partials/email_founder_header.hbs',
        textFile: 'partials/email_founder_header.txt.hbs',
    },
    {
        id: 'email_marketing_footer',
        htmlFile: 'partials/email_marketing_footer.hbs',
        textFile: 'partials/email_marketing_footer.txt.hbs',
    },
    {
        id: 'email_founder_footer',
        htmlFile: 'partials/email_founder_footer.hbs',
        textFile: 'partials/email_founder_footer.txt.hbs',
    },
] as const;

export const REFRESHED_EMAIL_TEMPLATE_CATALOG: readonly EmailTemplateCatalogEntry[] = [
    {
        id: 'account_inactivity_warning',
        subject: 'Action required: Sign in within 30 days to prevent account deletion',
        htmlFile: 'account_inactivity_warning.hbs',
        textFile: 'account_inactivity_warning.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            { name: 'inactive-free-account', data: {
                login_url: 'https://quantified-self.io/login', support_email: 'support@quantified-self.io', inactivity_months: 12,
            } },
            { name: 'legacy-inactive-free-account', data: {
                login_url: 'https://quantified-self.io/login', support_email: 'support@quantified-self.io',
            } },
        ],
    },
    {
        id: 'account_inactivity_final_reminder',
        subject: 'Final reminder: Sign in to prevent account deletion',
        htmlFile: 'account_inactivity_final_reminder.hbs',
        textFile: 'account_inactivity_final_reminder.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [{ name: 'inactive-free-account', data: {
            login_url: 'https://quantified-self.io/login', support_email: 'support@quantified-self.io',
            deletion_deadline: '13 December 2026 at 12:00:00 UTC',
        } }],
    },
    {
        id: 'registration_welcome',
        subject: 'Welcome to Quantified Self — a note from Dimitrios',
        htmlFile: 'registration_welcome.hbs',
        textFile: 'registration_welcome.txt.hbs',
        partials: FOUNDER_PARTIALS,
        previewCases: [
            {
                name: 'named-user',
                data: { first_name: 'Ada', product_url: 'https://quantified-self.io' },
            },
            {
                name: 'no-display-name',
                data: { first_name: '', product_url: 'https://quantified-self.io' },
            },
        ],
    },
    {
        id: 'welcome_email',
        subject: 'Your {{role}} membership is active',
        htmlFile: 'welcome_email.hbs',
        textFile: 'welcome_email.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'free',
                data: { role: 'Free', is_trial: false, ...FREE_PLAN, dashboard_url: 'https://quantified-self.io/dashboard' },
            },
            {
                name: 'basic-trial',
                data: { role: 'Basic', is_trial: true, ...BASIC_PLAN, dashboard_url: 'https://quantified-self.io/dashboard' },
            },
            {
                name: 'pro-paid',
                data: { role: 'Pro', is_trial: false, ...PRO_PLAN, dashboard_url: 'https://quantified-self.io/dashboard' },
            },
        ],
    },
    {
        id: 'subscription_upgrade',
        subject: 'You’re now on {{new_role}}',
        htmlFile: 'subscription_upgrade.hbs',
        textFile: 'subscription_upgrade.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'basic-to-pro',
                data: { old_role: 'Basic', new_role: 'Pro', ...PRO_PLAN, dashboard_url: 'https://quantified-self.io/dashboard' },
            },
        ],
    },
    {
        id: 'subscription_downgrade',
        subject: 'Your membership is now {{new_role}}',
        htmlFile: 'subscription_downgrade.hbs',
        textFile: 'subscription_downgrade.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'pro-to-basic',
                data: {
                    old_role: 'Pro',
                    new_role: 'Basic',
                    ...BASIC_PLAN,
                    device_sync_will_end: true,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
            {
                name: 'basic-to-free',
                data: {
                    old_role: 'Basic',
                    new_role: 'Free',
                    ...FREE_PLAN,
                    device_sync_will_end: false,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
            {
                name: 'unknown-role',
                data: {
                    old_role: 'Basic',
                    new_role: 'Legacy',
                    plan_details_available: false,
                    activity_description: '',
                    route_description: '',
                    ai_insights_description: '',
                    device_sync_description: '',
                    device_sync_will_end: false,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
        ],
    },
    {
        id: 'subscription_cancellation',
        subject: 'Your {{role}} membership will end on {{expiration_date}}',
        htmlFile: 'subscription_cancellation.hbs',
        textFile: 'subscription_cancellation.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'pro',
                data: {
                    role: 'Pro',
                    expiration_date: '15 January 2026',
                    grace_period_end: '14 February 2026',
                    ...FREE_AFTER_GRACE,
                    device_sync_will_end: true,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
            {
                name: 'basic',
                data: {
                    role: 'Basic',
                    expiration_date: '15 January 2026',
                    grace_period_end: '14 February 2026',
                    ...FREE_AFTER_GRACE,
                    device_sync_will_end: false,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
        ],
    },
    {
        id: 'subscription_time_gift',
        subject: 'We’ve added {{gifted_period_label}} to your {{role}} membership',
        htmlFile: 'subscription_time_gift.hbs',
        textFile: 'subscription_time_gift.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'basic-three-months',
                data: {
                    role: 'Basic',
                    gifted_months: 3,
                    gifted_period_label: '3 months',
                    new_access_date: '30 November 2026',
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
        ],
    },
    {
        id: 'subscription_expiring_soon',
        subject: 'Reminder: your {{role}} membership ends on {{expiration_date}}',
        htmlFile: 'subscription_expiring_soon.hbs',
        textFile: 'subscription_expiring_soon.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'pro',
                data: {
                    role: 'Pro',
                    expiration_date: '15 January 2026',
                    grace_period_end: '14 February 2026',
                    ...FREE_AFTER_GRACE,
                    device_sync_will_end: true,
                    membership_url: 'https://quantified-self.io/pricing',
                },
            },
        ],
    },
    {
        id: 'account_deleted_confirmation',
        subject: 'Your Quantified Self account has been deleted',
        htmlFile: 'account_deleted_confirmation.hbs',
        textFile: 'account_deleted_confirmation.txt.hbs',
        partials: TRANSACTIONAL_PARTIALS,
        previewCases: [
            {
                name: 'deleted',
                data: { support_email: 'support@quantified-self.io' },
            },
        ],
    },
] as const;

/**
 * Manual product-update campaigns are deliberately excluded from the default
 * transactional seed and smoke-test flows. They can be seeded only by naming
 * the template explicitly.
 */
export const MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG: readonly EmailTemplateCatalogEntry[] = [
    {
        id: 'marketing_campaign',
        subject: '{{subject}}',
        htmlFile: 'marketing_campaign.hbs',
        textFile: 'marketing_campaign.txt.hbs',
        partials: MARKETING_PARTIALS,
        previewCases: [{ name: 'sample', data: { subject: 'A note from Dimitrios', email_title: 'A note from Dimitrios', first_name: 'Ada', body_html: '<p>Hello from Quantified Self.</p>', body_text: 'Hello from Quantified Self.', cta_html: '', cta_text: '', product_url: 'https://quantified-self.io', settings_url: EMAIL_LINKS.privacySettings, unsubscribe_url: 'https://quantified-self.io/email/unsubscribe?token=preview' } }],
    },
    {
        id: COROS_DELIVERY_UPDATE_TEMPLATE_ID,
        subject: 'New: send activities and routes to COROS',
        htmlFile: 'coros_delivery_update.hbs',
        textFile: 'coros_delivery_update.txt.hbs',
        partials: [],
        previewCases: [
            {
                name: 'general-availability',
                data: {
                    first_name: 'Dimitrios',
                    coros_tools_url: 'https://quantified-self.io/services?serviceName=COROS%20API',
                    settings_url: 'https://quantified-self.io/settings',
                },
            },
        ],
    },
    {
        id: MCP_CONNECTION_UPDATE_TEMPLATE_ID,
        subject: 'Reconnect your Quantified Self ChatGPT app',
        htmlFile: 'mcp_connection_update.hbs',
        textFile: 'mcp_connection_update.txt.hbs',
        partials: [],
        previewCases: [
            {
                name: 'active-pro-member',
                data: {
                    first_name: 'Dimitrios',
                    mcp_settings_url: 'https://quantified-self.io/services?serviceName=mcp&utm_source=mcp_connection_update_email&utm_medium=email&utm_campaign=mcp_connection_update&utm_content=connection_settings',
                },
            },
        ],
    },
] as const;

export const LOCAL_EMAIL_TEMPLATE_CATALOG: readonly EmailTemplateCatalogEntry[] = [
    ...REFRESHED_EMAIL_TEMPLATE_CATALOG,
    ...MANUAL_CAMPAIGN_EMAIL_TEMPLATE_CATALOG,
] as const;

export function selectRefreshedTemplates(requestedIds?: readonly string[]): readonly EmailTemplateCatalogEntry[] {
    if (!requestedIds || requestedIds.length === 0) {
        return REFRESHED_EMAIL_TEMPLATE_CATALOG;
    }

    const catalogById = new Map(REFRESHED_EMAIL_TEMPLATE_CATALOG.map(entry => [entry.id, entry]));

    const selected = requestedIds.map(id => {
        if (id === DEVELOPMENT_UPDATE_TEMPLATE_ID) {
            throw new Error(`${DEVELOPMENT_UPDATE_TEMPLATE_ID} is intentionally excluded from email lifecycle seeding.`);
        }

        const entry = catalogById.get(id);

        if (!entry) {
            throw new Error(`Unknown refreshed email template '${id}'.`);
        }

        return entry;
    });

    return selected;
}

export function selectSeedableTemplates(requestedIds?: readonly string[]): readonly EmailTemplateCatalogEntry[] {
    if (!requestedIds || requestedIds.length === 0) {
        return REFRESHED_EMAIL_TEMPLATE_CATALOG;
    }

    const catalogById = new Map(LOCAL_EMAIL_TEMPLATE_CATALOG.map(entry => [entry.id, entry]));

    return requestedIds.map(id => {
        if (id === DEVELOPMENT_UPDATE_TEMPLATE_ID) {
            throw new Error(`${DEVELOPMENT_UPDATE_TEMPLATE_ID} is intentionally excluded from email lifecycle seeding.`);
        }

        const entry = catalogById.get(id);

        if (!entry) {
            throw new Error(`Unknown seedable email template '${id}'.`);
        }

        return entry;
    });
}
