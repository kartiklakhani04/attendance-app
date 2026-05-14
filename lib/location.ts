const EARTH_RADIUS_M = 6_371_000;

/**
 * Returns true if the user's position is within the given radius of a centre
 * point. Uses the Haversine formula (same as the API) so results are
 * consistent between client-side pre-checks and server-side validation.
 */
export function isWithinRadius(
    userLat: number,
    userLng: number,
    centerLat: number,
    centerLng: number,
    radiusMeters: number,
): boolean {
    return haversineDistance(userLat, userLng, centerLat, centerLng) <= radiusMeters;
}

/**
 * Returns the great-circle distance in metres between two WGS-84 coordinates.
 */
export function haversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
): number {
    const phi1 = toRad(lat1);
    const phi2 = toRad(lat2);
    const dPhi = toRad(lat2 - lat1);
    const dLambda = toRad(lon2 - lon1);
    const a =
        Math.sin(dPhi / 2) ** 2 +
        Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
    return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg: number): number {
    return (deg * Math.PI) / 180;
}
