import { BreadcrumbEntity } from "../../components/Breadcrumbs.jsx";
import { useResource } from "../../api/hooks.js";
import { Card, Resource, Title } from "../../components/ui.jsx";

export function ManagedStation({ children }) {
  const stations = useResource("/stations/managed");
  if (!stations.data)
    return (
      <>
        <Title title="Station workspace" />
        <Resource result={stations}>{() => null}</Resource>
      </>
    );
  return (
    <Resource result={stations}>
      {({ stations }) =>
        stations.length ? (
          <>
            <BreadcrumbEntity kind="station" label={stations[0].name} />
            {children(stations[0])}
          </>
        ) : (
          <>
            <Title title="Station assignment required" />
            <Card title="No managed station">
              <p className="empty">
                A station must be assigned to your manager account before you
                can use this workspace. Ask an administrator to assign your
                station.
              </p>
            </Card>
          </>
        )
      }
    </Resource>
  );
}
