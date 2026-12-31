import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ServiceSourceIconComponent } from './service-source-icon.component';
import { AppEventService } from '../../../services/app.event.service';
import { of } from 'rxjs';
import { EventInterface, ServiceNames, User } from '@sports-alliance/sports-lib';
import { MatIconRegistry } from '@angular/material/icon';
import { buildSourceProviderPresentation } from '../../../helpers/provider-presentation.helper';

describe('ServiceSourceIconComponent', () => {
    let component: ServiceSourceIconComponent;
    let fixture: ComponentFixture<ServiceSourceIconComponent>;
    let eventService: any;

    let iconRegistry: {
        getDefaultFontSetClass: ReturnType<typeof vi.fn>;
        getNamedSvgIcon: ReturnType<typeof vi.fn>;
    };

    beforeEach(async () => {
        eventService = {
            getEventMetaDataKeys: vi.fn().mockReturnValue(of([]))
        };
        iconRegistry = {
            getDefaultFontSetClass: vi.fn(() => ['material-icons']),
            getNamedSvgIcon: vi.fn(() => {
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                return of(svg);
            }),
        };

        await TestBed.configureTestingModule({
            imports: [ServiceSourceIconComponent],
            providers: [
                { provide: AppEventService, useValue: eventService },
                { provide: MatIconRegistry, useValue: iconRegistry }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(ServiceSourceIconComponent);
        component = fixture.componentInstance;
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should render an explicit service source without an event lookup', () => {
        component.sourceServiceName = ServiceNames.SuuntoApp;

        component.ngOnChanges({
            sourceServiceName: {
                currentValue: ServiceNames.SuuntoApp,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true
            }
        });

        expect(eventService.getEventMetaDataKeys).not.toHaveBeenCalled();
        expect(component.serviceName).toBe(ServiceNames.SuuntoApp);
        expect(component.serviceLogo).toBe('suunto');
    });

    it('should detect Garmin service source', () => {
        const user = { getID: () => 'user-1' } as any as User;
        const event = { getID: () => 'event-1' } as any as EventInterface;
        eventService.getEventMetaDataKeys.mockReturnValue(of([ServiceNames.GarminAPI]));

        component.user = user;
        component.event = event;
        component.ngOnChanges({
            user: { currentValue: user, previousValue: null, firstChange: true, isFirstChange: () => true },
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(component.serviceName).toBe(ServiceNames.GarminAPI);
        expect(component.serviceLogo).toBe('garmin');
    });

    it('should not query metadata when no lookup user is provided', () => {
        const event = { getID: () => 'event-1' } as any as EventInterface;

        component.user = null;
        component.event = event;
        component.ngOnChanges({
            user: { currentValue: null, previousValue: null, firstChange: true, isFirstChange: () => true },
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(eventService.getEventMetaDataKeys).not.toHaveBeenCalled();
        expect(component.serviceName).toBeNull();
        expect(component.serviceLogo).toBeNull();
    });

    it('should detect Suunto service source', () => {
        const user = { getID: () => 'user-1' } as any as User;
        const event = { getID: () => 'event-1' } as any as EventInterface;
        eventService.getEventMetaDataKeys.mockReturnValue(of([ServiceNames.SuuntoApp]));

        component.user = user;
        component.event = event;
        component.ngOnChanges({
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(component.serviceName).toBe(ServiceNames.SuuntoApp);
        expect(component.serviceLogo).toBe('suunto');
    });

    it('should detect Coros service source', () => {
        const user = { getID: () => 'user-1' } as any as User;
        const event = { getID: () => 'event-1' } as any as EventInterface;
        eventService.getEventMetaDataKeys.mockReturnValue(of([ServiceNames.COROSAPI]));

        component.user = user;
        component.event = event;
        component.ngOnChanges({
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(component.serviceName).toBe(ServiceNames.COROSAPI);
        expect(component.serviceLogo).toBe('coros');
    });

    it('should detect Wahoo service source', () => {
        const user = { getID: () => 'user-1' } as any as User;
        const event = { getID: () => 'event-1' } as any as EventInterface;
        eventService.getEventMetaDataKeys.mockReturnValue(of([ServiceNames.WahooAPI]));

        component.user = user;
        component.event = event;
        component.ngOnChanges({
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(component.serviceName).toBe(ServiceNames.WahooAPI);
        expect(component.serviceLogo).toBe('wahoo');
        expect(component.serviceDisplayName).toBe('Wahoo');
    });

    it('renders Wahoo through the shared SVG icon registry', () => {
        component.sourceServiceName = ServiceNames.WahooAPI;
        component.ngOnChanges({
            sourceServiceName: {
                currentValue: ServiceNames.WahooAPI,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true
            }
        });
        fixture.detectChanges();

        expect(iconRegistry.getNamedSvgIcon).toHaveBeenCalled();
        expect(iconRegistry.getNamedSvgIcon.mock.calls[0][0]).toBe('wahoo');
    });

    it('renders the official square Google Health logo and visible name through the registry', () => {
        fixture.componentRef.setInput('sourceServiceName', ServiceNames.GoogleHealthAPI);
        fixture.componentRef.setInput('showText', true);
        fixture.componentRef.setInput('iconWidth', 92);
        fixture.componentRef.setInput('iconHeight', 28);
        fixture.detectChanges();

        const icon: HTMLElement = fixture.nativeElement.querySelector('mat-icon');
        expect(iconRegistry.getNamedSvgIcon).toHaveBeenCalledWith('google-health', '');
        expect(icon.getAttribute('data-mat-icon-name')).toBe('google-health');
        expect(icon.style.width).toBe('28px');
        expect(icon.style.height).toBe('28px');
        expect(icon.classList.contains('service-logo--google-health')).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Google Health');
        expect(eventService.getEventMetaDataKeys).not.toHaveBeenCalled();
    });

    it.each([
        { keys: [ServiceNames.GoogleHealthAPI], logo: 'google-health' },
        { keys: [ServiceNames.GoogleHealthAPI, ServiceNames.GarminAPI], logo: 'garmin' },
    ])('detects an imported Google Health activity and preserves existing source precedence for $keys', ({ keys, logo }) => {
        const user = new User('owner');
        // SAFETY: Source icon lookup only needs the synthetic event ID.
        const event = { getID: () => 'event-1' } as EventInterface;
        eventService.getEventMetaDataKeys.mockReturnValue(of(keys));
        fixture.componentRef.setInput('user', user);
        fixture.componentRef.setInput('event', event);
        fixture.detectChanges();

        expect(iconRegistry.getNamedSvgIcon).toHaveBeenCalledWith(logo, '');
        expect(fixture.nativeElement.querySelector('mat-icon').getAttribute('data-mat-icon-name')).toBe(logo);
    });

    it('should clear stale service source when the next lookup has no keys', () => {
        const user = { getID: () => 'user-1' } as any as User;
        const event = { getID: () => 'event-1' } as any as EventInterface;

        eventService.getEventMetaDataKeys.mockReturnValueOnce(of([ServiceNames.GarminAPI]));
        component.user = user;
        component.event = event;
        component.ngOnChanges({
            event: { currentValue: event, previousValue: null, firstChange: true, isFirstChange: () => true }
        });

        expect(component.serviceName).toBe(ServiceNames.GarminAPI);
        expect(component.serviceLogo).toBe('garmin');

        eventService.getEventMetaDataKeys.mockReturnValueOnce(of([]));
        component.ngOnChanges({
            event: { currentValue: event, previousValue: event, firstChange: false, isFirstChange: () => false }
        });

        expect(component.serviceName).toBeNull();
        expect(component.serviceLogo).toBeNull();
    });

    it('should map service names to user-friendly sync labels', () => {
        component.presentation = buildSourceProviderPresentation(ServiceNames.GarminAPI);
        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
        });
        expect(component.serviceDisplayName).toBe('Garmin');

        component.presentation = buildSourceProviderPresentation(ServiceNames.SuuntoApp);
        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: false,
                isFirstChange: () => false,
            },
        });
        expect(component.serviceDisplayName).toBe('Suunto');

        component.presentation = buildSourceProviderPresentation(ServiceNames.COROSAPI);
        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: false,
                isFirstChange: () => false,
            },
        });
        expect(component.serviceDisplayName).toBe('COROS');
    });

    it('should expose a human-readable tooltip only when enabled', () => {
        component.presentation = buildSourceProviderPresentation(ServiceNames.GarminAPI);
        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
        });

        expect(component.serviceTooltip).toBe('Synced from Garmin');

        component.showTooltip = false;
        component.ngOnChanges({
            showTooltip: {
                currentValue: false,
                previousValue: true,
                firstChange: false,
                isFirstChange: () => false,
            },
        });

        expect(component.serviceTooltip).toBe('');
    });

    it('should include a Garmin device model when a single imported device is clear', () => {
        const event = {
            getActivities: () => [{ creator: { name: 'Edge 540' } }],
        } as unknown as EventInterface;

        component.event = event;
        component.sourceServiceName = ServiceNames.GarminAPI;
        component.ngOnChanges({
            sourceServiceName: {
                currentValue: ServiceNames.GarminAPI,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
            event: {
                currentValue: event,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
        });

        expect(component.serviceDisplayName).toBe('Garmin Edge 540');
        expect(component.serviceTooltip).toBe('Synced from Garmin Edge 540');
    });

    it('should hide source text when it duplicates a visible device label', () => {
        component.presentation = {
            ...buildSourceProviderPresentation(ServiceNames.GarminAPI),
            displayLabel: 'Garmin Edge MTB',
        };
        component.showText = true;
        component.showIcon = false;
        component.suppressedTextLabels = ['  garmin   edge mtb  '];

        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
        });
        fixture.detectChanges();

        expect(component.shouldShowText).toBe(false);
        expect(fixture.nativeElement.querySelector('.service-source-text')).toBeNull();
    });

    it('should keep source text when it differs from the visible device label', () => {
        component.presentation = buildSourceProviderPresentation(ServiceNames.SuuntoApp);
        component.showText = true;
        component.showIcon = false;
        component.suppressedTextLabels = ['Garmin Edge MTB'];

        component.ngOnChanges({
            presentation: {
                currentValue: component.presentation,
                previousValue: null,
                firstChange: true,
                isFirstChange: () => true,
            },
        });
        fixture.detectChanges();

        expect(component.shouldShowText).toBe(true);
        expect(fixture.nativeElement.querySelector('.service-source-text')?.textContent?.trim()).toBe('Suunto');
    });
});
