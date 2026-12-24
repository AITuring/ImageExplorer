#import <AppKit/AppKit.h>
#import <CoreLocation/CoreLocation.h>
#import <Foundation/Foundation.h>
#import <MapKit/MapKit.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

void imageexplorer_set_app_icon(const uint8_t *bytes, size_t len) {
    if (bytes == NULL || len == 0) return;
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:bytes length:len];
        if (data == nil) return;
        NSImage *image = [[NSImage alloc] initWithData:data];
        if (image == nil) return;
        [NSApp setApplicationIconImage:image];
    }
}

static NSString *imageexplorer_join_address(MKPlacemark *placemark) {
    if (placemark == nil) return @"";
    NSMutableArray<NSString *> *parts = [NSMutableArray array];
    NSArray<NSString *> *candidates = @[
        placemark.locality ?: @"",
        placemark.subLocality ?: @"",
        placemark.thoroughfare ?: @"",
        placemark.subThoroughfare ?: @"",
    ];
    for (NSString *raw in candidates) {
        NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (trimmed.length == 0) continue;
        // Avoid duplicating street number if thoroughfare already contains it.
        if (parts.count > 0 && [parts.lastObject containsString:trimmed]) continue;
        [parts addObject:trimmed];
    }
    if (parts.count == 0 && placemark.administrativeArea.length > 0) {
        [parts addObject:placemark.administrativeArea];
    }
    return [parts componentsJoinedByString:@" "];
}

// Performs a native macOS MapKit local search and returns a UTF-8 JSON array.
// Must be invoked off the main thread so the main RunLoop can deliver the
// MKLocalSearch completion handler without deadlocking.
uint8_t *imageexplorer_search_places(const char *query, size_t *out_len) {
    if (query == NULL || out_len == NULL) return NULL;
    *out_len = 0;

    @autoreleasepool {
        NSString *nsQuery = [[NSString stringWithUTF8String:query]
            stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (nsQuery == nil || nsQuery.length == 0) return NULL;

        MKLocalSearchRequest *request = [[MKLocalSearchRequest alloc] init];
        request.naturalLanguageQuery = nsQuery;

        MKLocalSearch *search = [[MKLocalSearch alloc] initWithRequest:request];
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block NSArray<NSDictionary *> *results = @[];

        [search startWithCompletionHandler:^(MKLocalSearchResponse * _Nullable response, NSError * _Nullable error) {
            if (error == nil && response.mapItems.count > 0) {
                NSMutableArray<NSDictionary *> *items = [NSMutableArray array];
                NSUInteger limit = MIN((NSUInteger)8, response.mapItems.count);
                for (NSUInteger i = 0; i < limit; i++) {
                    MKMapItem *item = response.mapItems[i];
                    MKPlacemark *pm = item.placemark;
                    if (pm == nil) continue;
                    CLLocationCoordinate2D coord = pm.coordinate;
                    if (!CLLocationCoordinate2DIsValid(coord)) continue;
                    if (coord.latitude == 0.0 && coord.longitude == 0.0) continue;

                    NSString *name = item.name ?: pm.name ?: @"";
                    if (name.length == 0) continue;

                    NSString *city = pm.locality ?: pm.administrativeArea ?: @"";
                    NSString *district = pm.subLocality ?: @"";
                    NSString *address = imageexplorer_join_address(pm);
                    NSString *countryCode = pm.ISOcountryCode ?: @"";

                    [items addObject:@{
                        @"name": name,
                        @"city": city,
                        @"district": district,
                        @"address": address,
                        @"countryCode": countryCode,
                        @"latitude": @(coord.latitude),
                        @"longitude": @(coord.longitude),
                    }];
                }
                results = items;
            }
            dispatch_semaphore_signal(sem);
        }];

        dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(10 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(sem, timeout) != 0) {
            [search cancel];
            return NULL;
        }

        NSError *jsonError = nil;
        NSData *jsonData = [NSJSONSerialization dataWithJSONObject:results options:0 error:&jsonError];
        if (jsonError != nil || jsonData == nil || jsonData.length == 0) {
            return NULL;
        }

        uint8_t *buffer = (uint8_t *)malloc(jsonData.length);
        if (buffer == NULL) return NULL;
        memcpy(buffer, jsonData.bytes, jsonData.length);
        *out_len = jsonData.length;
        return buffer;
    }
}
