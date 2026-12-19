// Reads the lists from Firestore with the Firebase Admin SDK.
// The service account key comes from the FIREBASE_SERVICE_ACCOUNT environment variable
// (the whole JSON file as one value). It is never stored in this public repo.
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

let db;

function firestore() {
  if (db) return db;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set");
  const app = getApps()[0] ?? initializeApp({ credential: cert(JSON.parse(raw)) });
  db = getFirestore(app);
  return db;
}

export const firestoreStore = {
  async getLists() {
    const snap = await firestore().collection("lists").get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },
  async addItem(listId, data) {
    const ref = await firestore().collection("lists").doc(listId).collection("items").add(data);
    return ref.id;
  },
  async updateItem(listId, itemId, patch) {
    await firestore().collection("lists").doc(listId).collection("items").doc(itemId).update(patch);
  },
  async deleteItems(listId, itemIds) {
    const col = firestore().collection("lists").doc(listId).collection("items");
    for (let i = 0; i < itemIds.length; i += 450) {
      const batch = firestore().batch();
      for (const id of itemIds.slice(i, i + 450)) batch.delete(col.doc(id));
      await batch.commit();
    }
  },
  async addList(data) {
    const ref = await firestore().collection("lists").add(data);
    return ref.id;
  },
  async updateList(listId, patch) {
    await firestore().collection("lists").doc(listId).update(patch);
  },
  async deleteList(listId, itemIds) {
    await this.deleteItems(listId, itemIds);
    await firestore().collection("lists").doc(listId).delete();
  },
  async getItems(listId) {
    const snap = await firestore().collection("lists").doc(listId).collection("items").get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  },
};
