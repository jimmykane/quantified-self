import { AdminDemoAccountsComponent } from '../admin-demo-accounts/admin-demo-accounts.component';
import { AppHapticsService } from '../../../services/app.haptics.service';
import { Component, OnDestroy, OnInit, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { AdminUserOverviewComponent } from '../admin-user-overview/admin-user-overview.component';
import { AdminUserTableComponent } from '../admin-user-table/admin-user-table.component';

@Component({
    selector: 'app-admin-user-workspace',
    standalone: true,
    imports: [
        MatButtonModule,
        MatIconModule,
        MatTabsModule,
        MatTooltipModule,
        RouterModule,
        PageHeaderComponent,
        AdminUserOverviewComponent,
        AdminUserTableComponent,
        AdminDemoAccountsComponent,
    ],
    templateUrl: './admin-user-workspace.component.html',
    styleUrls: ['./admin-user-workspace.component.scss'],
})
export class AdminUserWorkspaceComponent implements OnInit, OnDestroy {
    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly destroy$ = new Subject<void>();
    private readonly haptics = inject(AppHapticsService);
    private readonly tabs = ['overview', 'users', 'demos'];
    private activeQueryTab = 'overview';

    readonly table = viewChild(AdminUserTableComponent);
    readonly focusUid = signal('');
    readonly selectedTabIndex = signal(0);

    ngOnInit(): void {
        this.route.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe(params => {
            const index = Math.max(0, this.tabs.indexOf(params.get('tab') ?? ''));
            this.activeQueryTab = this.tabs[index];
            this.selectedTabIndex.set(index);
        });
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    showDemo(uid: string): void {
        this.focusUid.set(uid);
        this.selectTab(2, false);
    }

    selectTab(index: number, feedback = true): void {
        const normalizedIndex = this.tabs[index] ? index : 0;
        const queryTab = this.tabs[normalizedIndex];
        this.selectedTabIndex.set(normalizedIndex);

        if (queryTab === this.activeQueryTab) {
            return;
        }

        if (feedback) this.haptics.selection();

        if (queryTab !== 'demos') this.focusUid.set('');
        this.activeQueryTab = queryTab;
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { tab: queryTab },
            queryParamsHandling: 'merge',
            replaceUrl: true,
        });
    }
}
