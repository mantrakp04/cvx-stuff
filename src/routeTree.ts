import { rootRoute } from "./routes/__root";
import { indexRoute } from "./routes/index";
import { studioRoute } from "./routes/studio";

export const routeTree = rootRoute.addChildren([indexRoute, studioRoute]);
