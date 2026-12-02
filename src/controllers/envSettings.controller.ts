import { NextFunction, Request, Response } from "express";
import { describeEnv, saveEnv } from "../services/runtimeEnv";

/** GET /api/admin/env — the editable backend settings and where each value comes from (secrets masked). */
export const getEnvSettings = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    res.status(200).json({ success: true, fields: await describeEnv() });
  } catch (error: any) {
    next(new Error(`Failed to load environment settings: ${error.message}`));
  }
};

/** PUT /api/admin/env { values: { KEY: "value" | "" } } — "" clears an admin value. */
export const updateEnvSettings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const values = req.body?.values;
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      res.status(400).json({ success: false, message: "Send { values: { KEY: value } }" });
      return;
    }
    const errors = await saveEnv(values, req.user?.name || req.user?.email || "admin");
    if (Object.keys(errors).length) {
      res.status(400).json({ success: false, message: "Some values are not valid", errors });
      return;
    }
    res.status(200).json({ success: true, message: "Saved", fields: await describeEnv() });
  } catch (error: any) {
    next(new Error(`Failed to save environment settings: ${error.message}`));
  }
};
