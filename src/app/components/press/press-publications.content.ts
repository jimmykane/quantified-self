export interface PressPublication {
  readonly publication: string;
  readonly url: string;
  readonly logo?: string;
  readonly logoAppearance?: 'symbol' | 'color';
}

// The homepage shares publication identities and links with the press page.
// Keep article descriptions and other press-only metadata in press-coverage.content.ts.
export const FIVE_K_RUNNER_PUBLICATION: PressPublication = {
  publication: 'the5krunner',
  url: 'https://the5krunner.com/2026/07/24/coach-platforms-still-independent-after-garmin/',
};

export const DC_RAINMAKER_PUBLICATION: PressPublication = {
  publication: 'DC Rainmaker',
  url: 'https://www.dcrainmaker.com/tools',
  logo: 'assets/logos/press/dcr-logo.png',
};

export const ANDROID_CENTRAL_PUBLICATION: PressPublication = {
  publication: 'Android Central',
  url: 'https://www.androidcentral.com/wearables/its-very-difficult-to-choose-between-amazfit-and-garmin',
  logo: 'assets/logos/press/android-central.svg',
};

export const FRAG_FITTY_PUBLICATION: PressPublication = {
  publication: 'Frag Fitty',
  url: 'https://fragfitty.de/artikel/open-source-fitness-apps-self-hosted',
  logo: 'assets/logos/press/frag-fitty.svg',
};

export const YAHOO_TECH_PUBLICATION: PressPublication = {
  publication: 'Yahoo Tech',
  url: 'https://tech.yahoo.com/wearables/articles/amazfit-could-beat-garmin-once-145300155.html',
  logo: 'assets/logos/press/yahoo-tech.svg',
};

export const MONTRE_CARDIO_GPS_PUBLICATION: PressPublication = {
  publication: 'Montre Cardio GPS',
  url: 'https://www.montre-cardio-gps.fr/9-appli-pour-le-sport-et-loutdoor-avec-une-montre-gps-comparees/',
  logo: 'assets/logos/press/montre.jpg',
  logoAppearance: 'symbol',
};

export const YEU_CHAY_BO_PUBLICATION: PressPublication = {
  publication: 'Yêu Chạy Bộ',
  url: 'https://yeuchaybo.com/thu-nghiem-so-sanh-ket-qua-do-nhip-tim-cua-fenix-3hr-vs-day-deo-nguc-magene-mover/',
  logo: 'assets/logos/press/yeu.svg',
};

export const MOOD_CHECKIN_PUBLICATION: PressPublication = {
  publication: 'Mood Check-in',
  url: 'https://www.moodcheckin.app/blog/quantified-self',
};

export const SPORT_LIFE_PUBLICATION: PressPublication = {
  publication: 'Sport Life',
  url: 'https://magazin-sportlife.ru/voprosi-expertam/vopros/kak-perejti-s-garmin-na-coros-suunto-ili-polar-i-sohranit-istoriyu-trenirovok',
  logo: 'assets/logos/press/sportlife.svg',
  logoAppearance: 'symbol',
};

export const FEATURED_PRESS_PUBLICATIONS = [
  FIVE_K_RUNNER_PUBLICATION,
  DC_RAINMAKER_PUBLICATION,
  ANDROID_CENTRAL_PUBLICATION,
  FRAG_FITTY_PUBLICATION,
] as const;

export const HOME_ADDITIONAL_PRESS_PUBLICATIONS = [
  YAHOO_TECH_PUBLICATION,
  MONTRE_CARDIO_GPS_PUBLICATION,
  YEU_CHAY_BO_PUBLICATION,
  MOOD_CHECKIN_PUBLICATION,
  SPORT_LIFE_PUBLICATION,
] as const;

export const REVIEWER_PRESS_PUBLICATIONS = [DC_RAINMAKER_PUBLICATION, ANDROID_CENTRAL_PUBLICATION, YEU_CHAY_BO_PUBLICATION] as const;
