#import "appkit_bridge.m"
#include <assert.h>

@interface FixtureApplication : NSObject
@property(nonatomic) pid_t processIdentifier;
@property(nonatomic, copy) NSString *localizedName;
@property(nonatomic, copy) NSString *bundleIdentifier;
@property(nonatomic) NSApplicationActivationPolicy activationPolicy;
@property(nonatomic, getter=isTerminated) BOOL terminated;
@end

@implementation FixtureApplication
@end

static FixtureApplication *fixture(NSString *bundle, NSApplicationActivationPolicy policy) {
    static pid_t offset = 1;
    FixtureApplication *app = [FixtureApplication new];
    app.processIdentifier = getpid() + offset++;
    app.localizedName = @"Fixture";
    app.bundleIdentifier = bundle;
    app.activationPolicy = policy;
    return app;
}

static id selectFrom(ADDesktopWatcher *watcher, NSString *name, NSArray *apps) {
    return [watcher preferredTarget:name inApplications:apps];
}

int main(void) {
    @autoreleasepool {
        ADDesktopWatcher *watcher = [ADDesktopWatcher new];
        watcher.blocked = [NSSet setWithArray:@[@"example.blocked", @"blocked display"]];
        FixtureApplication *regular = fixture(@"example.regular", NSApplicationActivationPolicyRegular);
        FixtureApplication *second = fixture(@"example.second", NSApplicationActivationPolicyRegular);
        FixtureApplication *accessory = fixture(@"example.accessory", NSApplicationActivationPolicyAccessory);
        FixtureApplication *prohibited = fixture(@"example.helper", NSApplicationActivationPolicyProhibited);
        FixtureApplication *terminated = fixture(@"example.blocked", NSApplicationActivationPolicyRegular);
        terminated.terminated = YES;

        assert(selectFrom(watcher, @"Fixture", @[accessory, prohibited, terminated, regular]) == regular);
        assert(selectFrom(watcher, @"Fixture", @[terminated, accessory, prohibited]) == accessory);
        assert(selectFrom(watcher, @"Fixture", @[terminated, prohibited]) == nil);
        assert(selectFrom(watcher, @"Fixture", @[regular, accessory, second]) == nil);
        assert(selectFrom(watcher, @"example.accessory", @[regular, accessory]) == accessory);

        FixtureApplication *blockedHelper = fixture(@"example.blocked", NSApplicationActivationPolicyProhibited);
        assert(selectFrom(watcher, @"Fixture", @[regular, blockedHelper]) == nil);
        blockedHelper.activationPolicy = NSApplicationActivationPolicyAccessory;
        assert(selectFrom(watcher, @"Fixture", @[blockedHelper, regular]) == nil);
        blockedHelper.localizedName = @"Blocked Display";
        blockedHelper.bundleIdentifier = regular.bundleIdentifier;
        assert(selectFrom(watcher, @"example.regular", @[regular, blockedHelper]) == nil);

        assert(ADRegistrationSeconds == 0.150);
        assert(ADQuietSeconds == 0.040);
    }
    return 0;
}
