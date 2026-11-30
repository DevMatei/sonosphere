import { useParams } from "react-router-dom";
import type { EventPage as EventData } from "../../shared/events";
import { t } from "../i18n";
import { useApi } from "../lib";
import { Async } from "../ui/base";
import { EventForm } from "./event-form";

export function EventEdit() {
  const id = useParams().id;
  const q = useApi<EventData>(`/event/${id}`);
  return (
    <Async q={q}>
      {(e) =>
        e.mine ? (
          <EventForm event={e} />
        ) : (
          <div className="wrap page narrow">
            <p className="muted">{t("events.onlyCreatorEdit")}</p>
          </div>
        )
      }
    </Async>
  );
}
