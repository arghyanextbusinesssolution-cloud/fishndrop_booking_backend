import express from "express";
import authMiddleware from "../middleware/auth.middleware";
import { vendorOnly } from "../middleware/admin.middleware";
import { applyAsVendor, getVendorProfile, listCategories, listVendors } from "../controllers/vendors/public.controller";
import { cancelRequest, createRequests, myRequests, payRequest, verifyPayment } from "../controllers/vendors/booking.controller";
import * as portal from "../controllers/vendors/portal.controller";

/** /api/vendors — event vendor marketplace (DJs, chefs, photographers, videographers…). */
const router = express.Router();

// Public
router.get("/categories", listCategories);
router.get("/", listVendors);
router.get("/profile/:slug", getVendorProfile);
router.post("/apply", applyAsVendor);

// Customers
router.post("/requests", authMiddleware, createRequests);
router.get("/requests/my", authMiddleware, myRequests);
router.post("/requests/:id/pay", authMiddleware, payRequest);
router.post("/requests/:id/verify-payment", authMiddleware, verifyPayment);
router.post("/requests/:id/cancel", authMiddleware, cancelRequest);

// Vendor portal (scoped to the logged-in vendor)
const p = express.Router();
p.use(authMiddleware, vendorOnly);
p.get("/me", portal.getMe);
p.patch("/profile", portal.updateProfile);
p.put("/rates", portal.submitRates);
p.delete("/rates/pending", portal.withdrawRates);
p.patch("/availability", portal.updateAvailability);
p.post("/media", portal.uploadMedia);
p.get("/requests", portal.listRequests);
p.post("/requests/:id/accept", portal.acceptRequest);
p.post("/requests/:id/decline", portal.declineRequest);
p.get("/bookings", portal.listBookings);
router.use("/portal", p);

export default router;
