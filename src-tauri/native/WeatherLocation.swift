import CoreLocation
import Foundation

typealias LocationCallback = @convention(c) (UInt64, Int32, Double, Double) -> Void

private final class WeatherFix: NSObject, CLLocationManagerDelegate {
    static var pending: [UInt64: WeatherFix] = [:]
    let id: UInt64
    let allowPrompt: Bool
    let callback: LocationCallback
    let manager = CLLocationManager()
    var requested = false

    init(id: UInt64, allowPrompt: Bool, callback: @escaping LocationCallback) {
        self.id = id
        self.allowPrompt = allowPrompt
        self.callback = callback
        super.init()
    }

    func start() {
        Self.pending[id] = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.delegate = self
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            self?.finish(2)
        }
        checkPermission()
    }

    func checkPermission() {
        switch manager.authorizationStatus {
        case .notDetermined:
            if allowPrompt { manager.requestWhenInUseAuthorization() } else { finish(1) }
        case .authorizedAlways, .authorizedWhenInUse:
            if !requested {
                requested = true
                manager.requestLocation()
            }
        default:
            finish(1)
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        checkPermission()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let fix = locations.last,
            (0...10000).contains(fix.horizontalAccuracy),
            (-300...30).contains(fix.timestamp.timeIntervalSinceNow),
            CLLocationCoordinate2DIsValid(fix.coordinate)
        else {
            finish(2)
            return
        }
        finish(0, (fix.coordinate.latitude * 100).rounded() / 100,
               (fix.coordinate.longitude * 100).rounded() / 100)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish((error as? CLError)?.code == .denied ? 1 : 2)
    }

    func finish(_ status: Int32, _ lat: Double = 0, _ lon: Double = 0) {
        guard Self.pending.removeValue(forKey: id) != nil else { return }
        manager.delegate = nil
        manager.stopUpdatingLocation()
        callback(id, status, lat, lon)
    }
}

@_cdecl("t2e_weather_location")
func t2eWeatherLocation(_ id: UInt64, _ allowPrompt: Int32, _ callback: @escaping LocationCallback) {
    DispatchQueue.main.async { WeatherFix(id: id, allowPrompt: allowPrompt != 0, callback: callback).start() }
}
