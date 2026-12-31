import { DOCUMENT } from '@angular/common';
import { Component, Inject, Input, OnDestroy, inject } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationSkipped, NavigationStart, Router } from '@angular/router';
import { RouteProgressService } from '../../services/route-progress.service';
import { Subscription } from 'rxjs';
import {
    hasAngularServerContext,
    isRouteLoaderSuppressedStartupDocument,
    isSameDocumentRoutePath,
} from '../../shared/public-startup-route';

@Component({
    selector: 'app-route-loader',
    templateUrl: './route-loader.component.html',
    styleUrls: ['./route-loader.component.scss'],
    standalone: false
})
export class RouteLoaderComponent implements OnDestroy {
    @Input() suppressed = false;
    public isLoading = false;
    readonly destinationProgress = inject(RouteProgressService);
    private navigationId: number | null = null;
    private routerSubscription: Subscription;
    private suppressInitialSameDocumentNavigation: boolean;

    constructor(
        private router: Router,
        @Inject(DOCUMENT) private documentRef: Document,
    ) {
        this.suppressInitialSameDocumentNavigation =
            hasAngularServerContext(this.documentRef) || isRouteLoaderSuppressedStartupDocument(this.documentRef);

        // Check if there's an active navigation already (e.g. on initial page load)
        const navigation = this.router.getCurrentNavigation();

        if (navigation) {
            this.navigationId = navigation.id;
            this.isLoading = !this.suppressInitialSameDocumentNavigation;
        }

        this.routerSubscription = this.router.events.subscribe((event) => {
            switch (true) {
                case event instanceof NavigationStart: {
                    this.navigationId = event.id;

                    if (this.shouldSuppressNavigation(event.url)) {
                        this.suppressInitialSameDocumentNavigation = false;
                        this.isLoading = false;
                        break;
                    }

                    this.suppressInitialSameDocumentNavigation = false;
                    this.isLoading = true;
                    break;
                }

                case event instanceof NavigationEnd:
                case event instanceof NavigationCancel:
                case event instanceof NavigationError:
                case event instanceof NavigationSkipped: {
                    if (this.navigationId !== null && event.id !== this.navigationId) break;
                    this.navigationId = null;
                    this.suppressInitialSameDocumentNavigation = false;
                    this.isLoading = false;
                    break;
                }

                default: {
                    break;
                }
            }
        });
    }

    ngOnDestroy(): void {
        if (this.routerSubscription) {
            this.routerSubscription.unsubscribe();
        }
    }

    private shouldSuppressNavigation(url: string): boolean {
        return this.suppressInitialSameDocumentNavigation && isSameDocumentRoutePath(this.documentRef, url);
    }
}
