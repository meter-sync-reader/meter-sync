import Dexie, { type Table } from "dexie";

export interface MeterReading {
  id?: number;
  syncId: string;
  communityId?: string;
  syncedAt?: number;
  apartment: string;
  reading: number;
  capturedAt: number;
  photo?: string;
}

export interface ApartmentCache {
  id: string;
  blocks: Array<{
    id: string;
    name: string;
    apartments: Array<{ id: string; flatNumber: string }>;
  }>;
  totalApartments: number;
  updatedAt: number;
}

export interface CachedAppState {
  id: string;
  user: {
    id: string;
    name: string;
    username: string;
    role: string;
    communityId: string;
  };
}

export interface BillingSetup {
  id: string;
  communityId?: string;
  unitRate: number;
  fixedCharge: number;
  otherCharges: number;
  updatedAt: number;
  syncedAt?: number;
}

class MeterDatabase extends Dexie {
  readings!: Table<MeterReading, number>;
  billingSetups!: Table<BillingSetup, string>;
  apartmentCaches!: Table<ApartmentCache, string>;
  appStates!: Table<CachedAppState, string>;

  constructor() {
    super("meter-log");
    this.version(1).stores({
      readings: "++id, apartment, capturedAt"
    });
    this.version(2).stores({
      readings: "++id, apartment, capturedAt",
      billingSetups: "id"
    });
    this.version(3)
      .stores({
        readings: "++id, apartment, capturedAt, syncId",
        billingSetups: "id"
      })
      .upgrade((transaction) =>
        transaction.table("readings").toCollection().modify((reading: MeterReading) => {
          reading.syncId = crypto.randomUUID();
        })
      );
    this.version(4).stores({
      readings: "++id, apartment, capturedAt, &syncId",
      billingSetups: "id",
      apartmentCaches: "id",
      appStates: "id"
    });
    this.version(5)
      .stores({
        readings: "++id, apartment, capturedAt, &syncId, communityId",
        billingSetups: "id",
        apartmentCaches: "id",
        appStates: "id"
      })
      .upgrade(async (transaction) => {
        const cachedState = await transaction.table("appStates").get("lastUser");
        const communityId = cachedState?.user?.communityId;
        if (typeof communityId === "string") {
          await transaction.table("readings").toCollection().modify((reading: MeterReading) => {
            if (!reading.communityId) reading.communityId = communityId;
          });
        }
      });
  }
}

export const db = new MeterDatabase();
