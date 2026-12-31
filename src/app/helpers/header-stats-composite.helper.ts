import { DataInterface, DynamicDataLoader } from '@sports-alliance/sports-lib';
import { normalizeUnitDerivedStatLabel, normalizeUnitDerivedTypeLabel } from './stat-label.helper';
import { EnduranceLabelContext, getEnduranceMetricLabel, SUSTAINABLE_DISTANCE_TYPE, SUSTAINABLE_DISTANCE_MIN_TYPE } from '@shared/endurance-metrics';

export type HeaderStatValueKind = 'avg' | 'min' | 'max' | 'single';

export interface HeaderStatValueItem {
  key: 'AVG' | 'MIN' | 'MAX' | 'VALUE';
  kind: HeaderStatValueKind;
  type: string;
  displayType: string;
  displayValue: string;
  displayUnit: string;
}

export interface HeaderStatCard {
  id: string;
  label: string;
  iconType: string;
  isComposite: boolean;
  valueItems: HeaderStatValueItem[];
}

interface MetricFamilyTypes {
  readonly familyType: string;
  readonly avgType?: string;
  readonly minType?: string;
  readonly maxType?: string;
}

const STAT_KIND_PREFIX_REGEX = /^(average|minimum|maximum)\s+/i;

const FAMILY_TYPES = new Set([
  ...Object.keys(DynamicDataLoader.dataTypeAvgDataType || {}),
  ...Object.keys(DynamicDataLoader.dataTypeMinDataType || {}),
  ...Object.keys(DynamicDataLoader.dataTypeMaxDataType || {}),
]);

const metricFamiliesByName = new Map<string, MetricFamilyTypes>();

for (const familyType of FAMILY_TYPES) {
  const key = familyType.trim().toLowerCase();

  if (!key || metricFamiliesByName.has(key)) continue;
  const avgType = DynamicDataLoader.dataTypeAvgDataType[familyType];
  const minType = DynamicDataLoader.dataTypeMinDataType[familyType];
  const maxType = DynamicDataLoader.dataTypeMaxDataType[familyType];

  if (avgType || minType || maxType) {
    metricFamiliesByName.set(key, Object.freeze({ familyType, avgType, minType, maxType }));
  }
}

// Resolve registered member names before trying their unqualified names.
for (const family of [...metricFamiliesByName.values()]) {
  for (const type of [family.avgType, family.minType, family.maxType]) {
    const key = type?.trim().toLowerCase();

    if (key && !metricFamiliesByName.has(key)) metricFamiliesByName.set(key, family);
  }
}

const toDisplayText = (value: unknown): string => {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value);
};

const stripTrailingDisplayUnit = (displayValue: string, displayUnit: string): string => {
  const value = displayValue.trim();
  const unit = displayUnit.trim();

  if (!unit || !value) {
    return value;
  }

  const lowerValue = value.toLowerCase();
  const lowerUnit = unit.toLowerCase();
  const spacedUnitSuffix = ` ${lowerUnit}`;

  if (lowerValue.endsWith(spacedUnitSuffix)) {
    return value.slice(0, value.length - spacedUnitSuffix.length).trim();
  }

  if (lowerValue.endsWith(lowerUnit)) {
    return value.slice(0, value.length - lowerUnit.length).trim();
  }

  return value;
};

const normalizeFamilyKey = (type: string): string => {
  return type.replace(STAT_KIND_PREFIX_REGEX, '').trim().toLowerCase();
};

export const resolveMetricFamilyTypes = (statType: string): MetricFamilyTypes | null => {
  if (!statType) {
    return null;
  }

  return metricFamiliesByName.get(statType.trim().toLowerCase())
    ?? metricFamiliesByName.get(normalizeFamilyKey(statType))
    ?? null;
};

const createValueItem = (
  kind: HeaderStatValueKind,
  key: HeaderStatValueItem['key'],
  stat: DataInterface
): HeaderStatValueItem => {
  return {
    kind,
    key,
    type: stat.getType(),
    displayType: normalizeUnitDerivedStatLabel(stat),
    displayValue: toDisplayText(stat.getDisplayValue()),
    displayUnit: toDisplayText(stat.getDisplayUnit()),
  };
};

const createSingleCard = (stat: DataInterface): HeaderStatCard => {
  return {
    id: `single:${stat.getType()}`,
    label: normalizeUnitDerivedStatLabel(stat),
    iconType: stat.getType(),
    isComposite: false,
    valueItems: [createValueItem('single', 'VALUE', stat)],
  };
};

export const buildHeaderStatCards = (
  displayedStats: DataInterface[],
  expandedStatsMap: Map<string, DataInterface>,
  singleValueTypes: string[] = [],
  labelContext?: EnduranceLabelContext
): HeaderStatCard[] => {
  if (!displayedStats.length) {
    return [];
  }

  const cards: HeaderStatCard[] = [];
  const processedKeys = new Set<string>();

  const singleValueTypeSet = new Set([...singleValueTypes, SUSTAINABLE_DISTANCE_TYPE, SUSTAINABLE_DISTANCE_MIN_TYPE,
    `${SUSTAINABLE_DISTANCE_TYPE} in miles`, `${SUSTAINABLE_DISTANCE_MIN_TYPE} in miles`]);

  const singleValueFamilySet = new Set<string>();

  const familyMatches = (familyType: string): boolean => {
    const normalizedFamilyType = familyType.toLowerCase();

    for (const configuredFamily of singleValueFamilySet.values()) {
      const normalizedConfiguredFamily = configuredFamily.toLowerCase();

      if (normalizedFamilyType === normalizedConfiguredFamily) {
        return true;
      }

      if (normalizedFamilyType.startsWith(`${normalizedConfiguredFamily} in `)) {
        return true;
      }
    }

    return false;
  };

  singleValueTypes.forEach((type) => {
    const family = resolveMetricFamilyTypes(type);

    if (family?.familyType) {
      singleValueFamilySet.add(family.familyType);
    }
  });

  displayedStats.forEach((stat) => {
    const familyTypes = resolveMetricFamilyTypes(stat.getType());

    const shouldForceSingle = singleValueTypeSet.has(stat.getType())
      || (!!familyTypes?.familyType && familyMatches(familyTypes.familyType));

    if (shouldForceSingle) {
      const singleKey = `single:${stat.getType()}`;

      if (processedKeys.has(singleKey)) {
        return;
      }

      processedKeys.add(singleKey);
      cards.push(createSingleCard(stat));

      return;
    }

    if (!familyTypes) {
      const singleKey = `single:${stat.getType()}`;

      if (processedKeys.has(singleKey)) {
        return;
      }

      processedKeys.add(singleKey);
      cards.push(createSingleCard(stat));

      return;
    }

    const familyKey = `family:${familyTypes.familyType}`;

    if (processedKeys.has(familyKey)) {
      return;
    }

    processedKeys.add(familyKey);

    const valueItems: HeaderStatValueItem[] = [];

    const familyEntries: Array<{ kind: HeaderStatValueKind; key: HeaderStatValueItem['key']; type?: string }> = [
      { kind: 'avg', key: 'AVG', type: familyTypes.avgType },
      { kind: 'min', key: 'MIN', type: familyTypes.minType },
      { kind: 'max', key: 'MAX', type: familyTypes.maxType },
    ];

    familyEntries.forEach((entry) => {
      if (!entry.type) {
        return;
      }

      const familyStat = expandedStatsMap.get(entry.type);

      if (!familyStat) {
        return;
      }

      const valueItem = createValueItem(entry.kind, entry.key, familyStat);
      valueItems.push({
        ...valueItem,
        displayValue: stripTrailingDisplayUnit(valueItem.displayValue, valueItem.displayUnit),
      });
    });

    if (!valueItems.length) {
      cards.push(createSingleCard(stat));

      return;
    }

    cards.push({
      id: familyKey,
      label: normalizeUnitDerivedTypeLabel(familyTypes.familyType, familyTypes.familyType),
      iconType: valueItems[0].type,
      isComposite: true,
      valueItems,
    });
  });

  return cards.map(card => ({
    ...card,
    label: getEnduranceMetricLabel(card.isComposite ? card.label : card.valueItems[0]?.type,
      { ...labelContext, surface: card.isComposite ? 'stream' : 'stat' }) ?? card.label,
    valueItems: card.valueItems.map(item => ({ ...item,
      displayType: getEnduranceMetricLabel(item.type, { ...labelContext, surface: 'stat' }) ?? item.displayType
    }))
  }));
};

export const expandStatsTypesForCompositeDiff = (statsTypes: string[]): string[] => {
  const expanded = new Set<string>();

  statsTypes.forEach((statType) => {
    expanded.add(statType);

    const familyTypes = resolveMetricFamilyTypes(statType);

    if (!familyTypes) {
      return;
    }

    if (familyTypes.avgType) {
      expanded.add(familyTypes.avgType);
    }

    if (familyTypes.minType) {
      expanded.add(familyTypes.minType);
    }

    if (familyTypes.maxType) {
      expanded.add(familyTypes.maxType);
    }
  });

  return [...expanded.values()];
};
