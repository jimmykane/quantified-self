import { Component, computed, DestroyRef, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { AppWhatsNewService } from '../../services/app.whats-new.service';
import { AppUpdateService } from '../../services/app.update.service';
import { AppAnalyticsService } from '../../services/app.analytics.service';
import { WhatsNewFeedComponent } from './whats-new-feed.component';
import { Router } from '@angular/router';
import { AppHapticsService } from '../../services/app.haptics.service';

@Component({
  selector: 'app-whats-new-dialog',
  standalone: true,
  imports: [
    CommonModule,
    MatDialogModule,
    MatButtonModule,
    WhatsNewFeedComponent,
    MatIconModule
  ],
  styleUrl: './whats-new-dialog.component.scss',
  template: `
    <div mat-dialog-title class="dialog-header">
      <mat-icon class="header-icon">notifications</mat-icon>
      <span class="header-text">Updates</span>
    </div>
    <mat-dialog-content class="dialog-content">
      <div class="dialog-body">
        @if (isUpdateAvailable()) {
          <div class="update-banner">
              <mat-icon>system_update</mat-icon>
              <div class="message">
                  <strong>New version available</strong>
                  <span>Reload to apply updates</span>
              </div>
              <button mat-flat-button class="qs-mat-primary" (click)="reload()">Reload</button>
          </div>
        }

        <div class="feed-wrapper">
          <app-whats-new-feed
            [limit]="1"
            [displayMode]="'full'"
            [notificationLayout]="true"
          ></app-whats-new-feed>
        </div>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button *ngIf="!isReleasesPage()" (click)="navigateToReleases()">View All Updates</button>
      <button mat-flat-button class="qs-mat-primary" type="button" (click)="close()">Got it</button>
    </mat-dialog-actions>
  `
})
export class WhatsNewDialogComponent implements OnInit {
  private readonly haptics = inject(AppHapticsService);
  private whatsNewService = inject(AppWhatsNewService);
  private readonly destroyRef = inject(DestroyRef);
  private updateService = inject(AppUpdateService);
  private analyticsService = inject(AppAnalyticsService);
  private router = inject(Router);
  private dialogRef = inject(MatDialogRef<WhatsNewDialogComponent>);
  public isReleasesPage = computed(() => this.router.url.includes('/releases'));

  public isUpdateAvailable = this.updateService.isUpdateAvailable;

  ngOnInit() {
    this.analyticsService.logEvent('click_whats_new');
    this.whatsNewService.markAsReadWhenLive(this.destroyRef);
  }

  reload() {
    if (!this.isUpdateAvailable()) return;
    this.haptics.selection();
    this.updateService.activateUpdate();
  }

  close(): void {
    this.haptics.selection();
    this.dialogRef.close();
  }

  navigateToReleases() {
    if (this.isReleasesPage()) return;
    this.haptics.selection();
    this.router.navigate(['/releases']);
    this.dialogRef.close();
  }
}
