import { describe, expect, it } from 'vitest';
import { applyGarageAction, configCost, defaultConfig, GarageError } from '../../shared/upgrade-catalog/garage';
import { ECONOMY } from '../../shared/configuration/game';
import { VEHICLES } from '../../shared/vehicle-catalog/vehicles';
import { PAINT_PRICES, UPGRADES } from '../../shared/upgrade-catalog/upgrades';

const PLATE = 'RVL 001';
const buy = (cfg: ReturnType<typeof defaultConfig>, upgrade: string) => applyGarageAction(cfg, { kind: 'buy', upgrade }, PLATE);

describe('garage economy', () => {
  it('offers at least 12 fictional cars, all free to pick', () => {
    expect(VEHICLES.length).toBeGreaterThanOrEqual(12);
    for (const v of VEHICLES) expect(configCost(defaultConfig(v.id, PLATE), PLATE).total).toBe(0);
  });

  it('charges upgrades and refunds them in full when sold', () => {
    let cfg = defaultConfig(undefined, PLATE);
    cfg = buy(cfg, 'turbo');
    expect(configCost(cfg, PLATE).remaining).toBe(ECONOMY.START_BUDGET - 2500);
    cfg = applyGarageAction(cfg, { kind: 'sell', upgrade: 'turbo' }, PLATE);
    expect(configCost(cfg, PLATE).remaining).toBe(ECONOMY.START_BUDGET);
  });

  it('refuses purchases over the €10,000 budget', () => {
    let cfg = defaultConfig(undefined, PLATE);
    cfg = buy(cfg, 'engine'); // 3500
    cfg = buy(cfg, 'turbo'); // 2500
    cfg = buy(cfg, 'nitrous'); // 2000
    cfg = buy(cfg, 'racing-tires'); // 1800 → 9800
    expect(() => buy(cfg, 'brakes')).toThrow(GarageError);
    expect(configCost(cfg, PLATE).remaining).toBe(200);
  });

  it('rejects unknown, duplicate and incompatible items', () => {
    const cfg = buy(defaultConfig(undefined, PLATE), 'sport-tires');
    expect(() => buy(cfg, 'free-money')).toThrow(/Unknown upgrade/);
    expect(() => buy(cfg, 'sport-tires')).toThrow(/already installed/);
    expect(() => buy(cfg, 'racing-tires')).toThrow(/replaces/);
    expect(() => applyGarageAction(cfg, { kind: 'vehicle', vehicleId: 'gta-infernus' }, PLATE)).toThrow(/Unknown vehicle/);
    expect(() => applyGarageAction(cfg, { kind: 'cosmetic', slot: 'primary', value: 'red; drop table' }, PLATE)).toThrow(GarageError);
    expect(() => applyGarageAction(cfg, { kind: 'cosmetic', slot: 'plate', value: '<script>' }, PLATE)).toThrow(GarageError);
    expect(() => applyGarageAction(cfg, { kind: 'nope' } as never, PLATE)).toThrow(GarageError);
  });

  it('never mutates the input configuration', () => {
    const cfg = defaultConfig(undefined, PLATE);
    const before = JSON.stringify(cfg);
    buy(cfg, 'ecu');
    expect(JSON.stringify(cfg)).toBe(before);
  });

  it('paints bought rims only, and refunds the paint with the rims', () => {
    const cos = (cfg: ReturnType<typeof defaultConfig>, slot: string, value: string) => applyGarageAction(cfg, { kind: 'cosmetic', slot, value }, PLATE);
    let cfg = defaultConfig(undefined, PLATE);
    expect(() => cos(cfg, 'rimColor', '#d01818')).toThrow(/rims first/);
    cfg = cos(cfg, 'rims', 'turbine');
    const rims = configCost(cfg, PLATE).total;
    expect(() => cos(cfg, 'rimColor', 'url(x)')).toThrow(GarageError);
    cfg = cos(cfg, 'rimColor', '#D01818');
    expect(cfg.cosmetics.rimColor).toBe('#d01818');
    expect(configCost(cfg, PLATE).total).toBe(rims + PAINT_PRICES.rim);
    cfg = cos(cfg, 'rims', 'mesh');
    expect(cfg.cosmetics.rimColor).toBe('#d01818');
    cfg = cos(cfg, 'rims', 'stock');
    expect(cfg.cosmetics.rimColor).toBe('stock');
    expect(configCost(cfg, PLATE).total).toBe(0);
  });

  it('prices every upgrade below the budget', () => {
    for (const u of UPGRADES) expect(u.price).toBeLessThan(ECONOMY.START_BUDGET);
  });
});
