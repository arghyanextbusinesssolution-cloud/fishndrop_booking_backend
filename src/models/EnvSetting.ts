import { Schema, model, Document } from "mongoose";

/**
 * A backend setting saved from Admin → Environment. Used only when the server's own .env does not
 * set that variable (the server's .env always wins). See services/runtimeEnv.ts.
 */
export interface IEnvSetting extends Document {
  key: string;
  value: string;
  updatedBy?: string;
  updatedAt: Date;
  createdAt: Date;
}

const envSettingSchema = new Schema<IEnvSetting>(
  {
    key: { type: String, required: true, unique: true, trim: true, maxlength: 100 },
    value: { type: String, default: "", maxlength: 4000 },
    updatedBy: { type: String, trim: true }
  },
  { timestamps: true }
);

export default model<IEnvSetting>("EnvSetting", envSettingSchema);
