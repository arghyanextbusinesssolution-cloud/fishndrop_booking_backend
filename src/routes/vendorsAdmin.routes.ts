import express from "express";
import authMiddleware from "../middleware/auth.middleware";
import adminOnly, { staffOrAdminOnly } from "../middleware/admin.middleware";
import * as a from "../controllers/vendors/admin.controller";

/** /api/admin/vendors — staff review/activate vendors; admins/owners set pricing and payouts. */
const router = express.Router();
router.use(authMiddleware, staffOrAdminOnly);

router.get("/summary", a.getSummary);
router.get("/categories", a.listCategoriesAdmin);
router.post("/categories", adminOnly, a.createCategory);
router.patch("/categories/:id", adminOnly, a.updateCategory);
router.get("/bookings", a.listAllBookings);
router.post("/bookings/:id/decline", a.staffDecline);
router.post("/bookings/:id/payout", adminOnly, a.markPayoutPaid);

router.get("/", a.listVendors);
router.get("/:id", a.getVendor);
router.patch("/:id", a.updateVendor);
router.delete("/:id", adminOnly, a.deleteVendor);
router.post("/:id/notes", a.addNote);
router.post("/:id/status", a.setStatus);
router.post("/:id/rates", a.decideRates);
router.patch("/:id/markup", adminOnly, a.setVendorMarkup);

export default router;
