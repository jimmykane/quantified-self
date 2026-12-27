import { AdminBillingPolicyComponent } from '../components/admin/admin-billing-policy/admin-billing-policy.component';
import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AdminDashboardComponent } from '../components/admin/admin-dashboard/admin-dashboard.component';
import { AdminMaintenanceComponent } from '../components/admin/admin-maintenance/admin-maintenance.component';
import { AdminUserWorkspaceComponent } from '../components/admin/admin-user-workspace/admin-user-workspace.component';
import { AdminChangelogComponent } from '../components/admin/admin-changelog/admin-changelog.component';
import { AdminMarketingComponent } from '../components/admin/admin-marketing/admin-marketing.component';
import { AdminQueueMonitorComponent } from '../components/admin/admin-queue-monitor/admin-queue-monitor.component';
import { RouterModule, Routes } from '@angular/router';
import { adminGuard } from '../authentication/admin.guard';
import { AdminInactiveAccountsComponent } from '../components/admin/admin-inactive-accounts/admin-inactive-accounts.component';

export const adminRoutes: Routes = [
    {
        path: '',
        component: AdminDashboardComponent,
        canActivate: [adminGuard]
    },
    {
        path: 'marketing',
        component: AdminMarketingComponent,
        canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Marketing'] }
    },
    {
        path: 'billing', component: AdminBillingPolicyComponent, canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Billing policy'], title: 'Billing policy', robots: 'noindex, nofollow' },
    },
    {
        path: 'inactive-accounts', component: AdminInactiveAccountsComponent, canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Inactive accounts'], title: 'Inactive accounts', robots: 'noindex, nofollow' }
    },
    {
        path: 'maintenance',
        component: AdminMaintenanceComponent,
        canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Maintenance'] }
    },
    {
        path: 'users',
        component: AdminUserWorkspaceComponent,
        canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Users'] }
    },
    {
        path: 'changelog',
        component: AdminChangelogComponent,
        canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Changelog'] }
    },
    {
        path: 'queues/workout',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Workouts'],
            queueView: 'workout'
        }
    },
    {
        path: 'queues/activity-sync',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Activity sync'],
            queueView: 'activity-sync'
        }
    },
    {
        path: 'queues/training-delivery',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: { shellHeader: ['Admin', 'Queues', 'Training delivery'], queueView: 'training-delivery' }
    },
    {
        path: 'queues/route-delivery-sync',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Route delivery sync'],
            queueView: 'route-delivery-sync'
        }
    },
    {
        path: 'queues/route-sync',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Route sync'],
            queueView: 'route-sync'
        }
    },
    {
        path: 'queues/sleep-sync',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Sleep sync'],
            queueView: 'sleep-sync'
        }
    },
    {
        path: 'queues/reparse',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Activity reparse'],
            queueView: 'reparse'
        }
    },
    {
        path: 'queues/route-reparse',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Route reparse'],
            queueView: 'route-reparse'
        }
    },
    {
        path: 'queues/derived-metrics',
        component: AdminQueueMonitorComponent,
        canActivate: [adminGuard],
        data: {
            shellHeader: ['Admin', 'Queues', 'Derived metrics'],
            queueView: 'derived'
        }
    }
];

@NgModule({
    imports: [
        CommonModule,
        RouterModule.forChild(adminRoutes),
        AdminDashboardComponent,
        AdminInactiveAccountsComponent,
        AdminBillingPolicyComponent,
        AdminMarketingComponent,
        AdminMaintenanceComponent,
        AdminUserWorkspaceComponent,
        AdminChangelogComponent,
        AdminQueueMonitorComponent
    ]
})
export class AdminModule { }
